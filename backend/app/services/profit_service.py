"""What is left of the money received (client change, 28 Dec 2026):

    collected - department fees              = gross profit
    - salaries - incentives - other costs    = profit

Everything counts by day, so any period can be chosen and its days always
add up to it:

- Collected is as in the collections report. A job's payments cover its
  department fee first (``report_repository.received_by_day``).
- A salary counts a little on each day the employee works here: the month's
  salary divided by the days of the month. Nobody has to enter it. Once the
  month is paid, what was paid counts instead, with the additional incentive
  and the extra money.
- A monthly cost counts the same way; another cost counts on its day.
- Days still to come are left out.

An incentive that is not paid yet is not counted: the admin may still change
it. An employee without a salary is named, because the profit is then too
high."""

import calendar
import json
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.models import BusinessCost, EmployeePay, User
from app.repositories import cost_repository, report_repository
from app.repositories import performance_repository as staff_repo
from app.repositories.readiness_repository import BUSINESS_TIMEZONE, business_today
from app.schemas.job import AssigneeRef
from app.schemas.report import (
    CostInPeriod,
    EmployeeCost,
    ProfitAmounts,
    ProfitDay,
    ProfitReport,
    SalaryMissing,
)
from app.services import cost_service, report_service
from app.services.pay_service import EMPLOYEE
from app.services.target_service import month_of, month_text, next_month

ZERO = Decimal("0.00")
PAISA = Decimal("0.01")
CENTRE = ZoneInfo(BUSINESS_TIMEZONE)

PerDay = dict[date, Decimal]


# ---------- days and months ----------


def days_of(month: date) -> list[date]:
    count = calendar.monthrange(month.year, month.month)[1]
    return [month.replace(day=n) for n in range(1, count + 1)]


def spread(amount: Decimal, days: list[date]) -> PerDay:
    """The amount over the days, to the paisa: they add up to it exactly."""
    so_far, parts = ZERO, {}
    for n, day in enumerate(days, start=1):
        until = (amount * n / len(days)).quantize(PAISA, ROUND_HALF_UP)
        parts[day] = until - so_far
        so_far = until
    return parts


# ---------- when somebody worked here ----------


def _stays(
    user: User, changes: list[tuple], first_salary: date | None
) -> list[tuple[date, date]]:
    """From and until when they were an active employee, both days included.

    From the day the account was made, or from the first month a salary was
    set for if that is earlier. Until they were made inactive or an admin."""
    active, role = True, user.role
    details = [json.loads(d) if d else {} for _, _, _, d in changes]
    for d in details:
        if "role" in d:
            role = d["role"]["old"]
            break
    since = user.created_at.astimezone(CENTRE).date()
    if first_salary is not None and first_salary < month_of(since):
        since = first_salary
    start: date | None = since if role == EMPLOYEE else None
    stays = []
    for (_, when, action, _), d in zip(changes, details, strict=True):
        if action == "user_deactivated":
            active = False
        elif action == "user_reactivated":
            active = True
        role = d["role"]["new"] if "role" in d else role
        day = when.astimezone(CENTRE).date()
        works_here = active and role == EMPLOYEE
        if start is not None and not works_here:
            stays.append((start, day))
            start = None
        elif start is None and works_here:
            start = day
    if start is not None and user.is_active and user.role == EMPLOYEE:
        stays.append((start, date.max))
    return stays


# ---------- salaries ----------


@dataclass
class _Staff:
    """What the employees cost, by day of the period."""

    salaries: PerDay = field(default_factory=lambda: defaultdict(lambda: ZERO))
    incentives: PerDay = field(default_factory=lambda: defaultdict(lambda: ZERO))
    people: list[EmployeeCost] = field(default_factory=list)
    missing: list[SalaryMissing] = field(default_factory=list)


def _month_cost(
    month: date, here: list[date], salary: Decimal | None, pay: EmployeePay | None
) -> tuple[PerDay, PerDay]:
    """(salary, incentives) of one person for each day of a month."""
    days = days_of(month)
    if pay is not None:
        # Over the days they were here; a pay for a month they were not in
        # is still money spent.
        return spread(pay.salary, here or days), spread(
            pay.bonus + pay.extra, here or days
        )
    each_day = spread(salary or ZERO, days)
    return {d: each_day[d] for d in here}, {}


def _staff(db: Session, first: date, last: date, months: list[date]) -> _Staff:
    salaries = staff_repo.salary_rows(db, last)
    pays = staff_repo.standing_pays_between(db, months[0], months[-1])
    changes: dict[int, list[tuple]] = defaultdict(list)
    for change in staff_repo.staff_changes(db):
        changes[change[0]].append(change)

    staff = _Staff()
    for user in staff_repo.everyone(db):
        own = salaries.get(user.id, [])
        stays = _stays(user, changes[user.id], own[0][0] if own else None)
        person = AssigneeRef.model_validate(user)
        days, salary_total, incentive_total, missing = 0, ZERO, ZERO, []
        for month in months:
            here = [d for d in days_of(month) if any(a <= d <= b for a, b in stays)]
            in_force = next((s for m, s in reversed(own) if m <= month), None)
            pay = pays.get((user.id, month))
            worked = sum(first <= d <= last for d in here)
            if pay is None and in_force is None:
                if worked:
                    missing.append(month_text(month))
                continue
            days += worked
            salary, incentives = _month_cost(month, here, in_force, pay)
            for day, amount in salary.items():
                if first <= day <= last:
                    staff.salaries[day] += amount
                    salary_total += amount
            for day, amount in incentives.items():
                if first <= day <= last:
                    staff.incentives[day] += amount
                    incentive_total += amount
        if salary_total or incentive_total:
            staff.people.append(
                EmployeeCost(
                    user=person,
                    days=days,
                    salary=salary_total,
                    incentives=incentive_total,
                )
            )
        if missing:
            staff.missing.append(SalaryMissing(user=person, months=missing))
    return staff


# ---------- other costs ----------


def _cost_days(cost: BusinessCost, months: list[date]) -> PerDay:
    if cost.day is not None:
        return {cost.day: cost.amount}
    return {
        day: amount
        for month in months
        if cost.from_month <= month
        and (cost.until_month is None or month <= cost.until_month)
        for day, amount in spread(cost.amount, days_of(month)).items()
    }


# ---------- the report ----------


def _amounts(
    collected: Decimal,
    department: Decimal,
    salaries: Decimal,
    incentives: Decimal,
    other: Decimal,
) -> dict[str, Decimal]:
    gross = collected - department
    return {
        "collected": collected,
        "department_fees": department,
        "gross_profit": gross,
        "salaries": salaries,
        "incentives": incentives,
        "other_costs": other,
        "profit": gross - salaries - incentives - other,
    }


def profit(db: Session, date_from: date | None, date_to: date | None) -> ProfitReport:
    date_from, date_to = report_service.period(db, date_from, date_to)
    last = min(date_to, business_today(db))
    if date_from > last:
        nothing = _amounts(ZERO, ZERO, ZERO, ZERO, ZERO)
        return ProfitReport(
            **nothing,
            date_from=date_from,
            date_to=date_to,
            counted_to=None,
            payment_count=0,
            by_day=[],
            by_employee=[],
            salary_missing=[],
            costs=[],
        )

    months = [month_of(date_from)]
    while next_month(months[-1]) <= last:
        months.append(next_month(months[-1]))
    received = report_repository.received_by_day(db, date_from, last)
    staff = _staff(db, date_from, last, months)

    costs = cost_repository.in_period(db, date_from, last)
    other: PerDay = defaultdict(lambda: ZERO)
    counted = []
    for cost, shown in zip(costs, cost_service.reads(db, costs), strict=True):
        amount = ZERO
        for day, part in _cost_days(cost, months).items():
            if date_from <= day <= last:
                other[day] += part
                amount += part
        counted.append(CostInPeriod(cost=shown, amount=amount))

    by_day = []
    for n in range((last - date_from).days + 1):
        day = date_from + timedelta(days=n)
        _, collected, department = received.get(day, (0, ZERO, ZERO))
        by_day.append(
            ProfitDay(
                date=day,
                **_amounts(
                    collected.quantize(PAISA),
                    department.quantize(PAISA),
                    staff.salaries[day],
                    staff.incentives[day],
                    other[day],
                ),
            )
        )
    return ProfitReport(
        **{
            name: sum((getattr(d, name) for d in by_day), ZERO)
            for name in ProfitAmounts.model_fields
        },
        date_from=date_from,
        date_to=date_to,
        counted_to=last,
        payment_count=sum(count for count, _, _ in received.values()),
        by_day=by_day,
        by_employee=staff.people,
        salary_missing=staff.missing,
        costs=counted,
    )
