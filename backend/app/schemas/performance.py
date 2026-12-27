"""Targets, leaderboard, employees' status and pay (25 Dec 2026).

On screen the bonus is called "additional incentive" (owner, 27 Dec 2026).
The fields and routes keep the names they had.

"Completed" always means finished jobs that count now: one job counts once,
for one person, on the centre's calendar (India). Pending and cancelled jobs
never count. A month is written "2026-12"."""

from datetime import date, datetime
from decimal import Decimal
from enum import StrEnum
from typing import Annotated

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from app.schemas.catalogue import CategoryRef
from app.schemas.fee import Amount, AmountOrZero
from app.schemas.job import MAX_DB_INT, AssigneeRef, JobRead, Reason

MONTH_PATTERN = r"^20\d{2}-(0[1-9]|1[0-2])$"
Month = Annotated[str, StringConstraints(pattern=MONTH_PATTERN)]


# ---------- targets ----------


class JobAmount(BaseModel):
    """What one finished job of a department earns."""

    category: CategoryRef
    amount: Decimal


class Targets(BaseModel):
    """The targets of one month."""

    month: str
    daily_target: int
    monthly_target: int
    # Before 27 Dec 2026 the incentive was one amount for reaching the
    # monthly target, and an extra for every job above it. Null since then.
    bonus_amount: Decimal | None
    extra_per_job: Decimal | None
    # The additional incentive: an amount for each finished job, by the
    # department of its service. A department that is not here earns nothing.
    # Null for an employee.
    job_amounts: list[JobAmount] | None = None


class TargetsRead(BaseModel):
    this_month: Targets
    # Only when an admin set something else from next month on.
    next_month: Targets | None
    # Who last changed this month's targets; null while they are the app's own.
    updated_by: AssigneeRef | None
    updated_at: datetime | None


class JobAmountSet(BaseModel):
    model_config = ConfigDict(extra="forbid")

    category_id: Annotated[int, Field(gt=0, le=MAX_DB_INT)]
    amount: Amount


class TargetsFrom(StrEnum):
    THIS_MONTH = "this_month"
    NEXT_MONTH = "next_month"


class TargetsUpdate(BaseModel):
    """Replaces the targets from this or next month on. Months that are over
    keep the targets they had."""

    model_config = ConfigDict(extra="forbid")

    applies_from: TargetsFrom
    daily_target: Annotated[int, Field(ge=1, le=1000)]
    monthly_target: Annotated[int, Field(ge=1, le=30000)]
    # The older way (see Targets); leave them out.
    bonus_amount: Amount | None = None
    extra_per_job: Amount | None = None
    # The whole list, one entry for a department. Left out: it stays.
    job_amounts: Annotated[list[JobAmountSet], Field(max_length=200)] | None = None

    @model_validator(mode="after")
    def they_fit_together(self) -> "TargetsUpdate":
        if self.monthly_target < self.daily_target:
            raise ValueError("The monthly target cannot be below the daily target.")
        if self.extra_per_job is not None and self.bonus_amount is None:
            raise ValueError("Set the amount before the extra for each job.")
        chosen = [a.category_id for a in self.job_amounts or []]
        if len(chosen) != len(set(chosen)):
            raise ValueError("Give each department one amount.")
        return self


# ---------- the additional incentive of a month ----------


class BonusRead(BaseModel):
    """The additional incentive an admin paid. A record only: the app moves
    no money."""

    id: int
    user: AssigneeRef
    month: str
    # As they were when it was given.
    completed_jobs: int
    monthly_target: int
    # Null for an employee.
    calculated_amount: Decimal | None
    amount: Decimal
    note: str | None
    given_by: AssigneeRef
    given_at: datetime
    # Set when an admin undid it.
    cancelled_at: datetime | None
    cancelled_by: AssigneeRef | None
    cancel_reason: str | None


class BonusStatus(StrEnum):
    NOT_REACHED = "not_reached"  # still below the monthly target
    DUE = "due"  # reached, and not paid yet
    GIVEN = "given"


class BonusState(BaseModel):
    status: BonusStatus
    # Completed jobs still missing to the monthly target.
    jobs_to_go: int
    # What the finished jobs earned so far (days on target count before the
    # monthly target is reached); null when nothing, and for an employee,
    # who sees the amount once it is paid.
    calculated_amount: Decimal | None
    bonus: BonusRead | None


BonusNote = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]


class BonusCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    month: Month
    amount: Amount
    # Shown to the employee with the bonus.
    note: BonusNote | None = None


class BonusCancel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Reason


# ---------- salary and pay ----------


class SalaryUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # From this month on, until another salary is set.
    month: Month
    amount: AmountOrZero


class PayRead(BaseModel):
    """What an employee was paid for a month. A record only: the app moves
    no money."""

    id: int
    user: AssigneeRef
    month: str
    # As they were when it was paid.
    completed_jobs: int
    monthly_target: int
    salary: Decimal
    # The additional incentive.
    bonus: Decimal
    extra: Decimal
    # salary + bonus + extra
    total: Decimal
    compliment: str | None
    improvement: str | None
    paid_by: AssigneeRef
    paid_at: datetime
    # Set when an admin undid it.
    cancelled_at: datetime | None
    cancelled_by: AssigneeRef | None
    cancel_reason: str | None


class EarnedAmount(BaseModel):
    """The finished jobs of one department that earn its amount."""

    category: CategoryRef
    jobs: int
    # Null while no amount is set for this department: they earn nothing.
    amount: Decimal | None
    total: Decimal


class PayState(BaseModel):
    """What to pay an employee for a month (admins)."""

    # In force in that month; null until an admin sets it.
    salary: Decimal | None
    # The additional incentive the finished jobs earned so far.
    bonus: Decimal
    # salary + bonus, before any extra money.
    total: Decimal
    paid: PayRead | None
    # How it is worked out, by department. Only the jobs of days on target,
    # or all of the month's once the monthly target is reached.
    bonus_items: list[EarnedAmount] = []
    # What had been worked out when it was paid; the admin may have paid
    # another amount. Null while not paid, and when nothing was earned.
    bonus_when_paid: Decimal | None = None
    # Paid already, but more was earned after that than was paid.
    bonus_missing: bool = False


class PayCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    month: Month
    # The additional incentive, when the admin changed it. Left out: what the
    # finished jobs earned.
    bonus: AmountOrZero | None = None
    # Added to the salary and the additional incentive.
    extra: AmountOrZero = Decimal("0.00")
    # Both are shown to the employee only.
    compliment: BonusNote | None = None
    improvement: BonusNote | None = None
    # The total the admin saw, extra included: refused (409) when a salary
    # or a finished job changed it in the meantime.
    total: Amount


class PayDue(BaseModel):
    """A month that is over and not (fully) paid yet."""

    user: AssigneeRef
    month: str
    salary: Decimal | None
    bonus: Decimal
    total: Decimal
    # Paid already, but more was earned after that than was paid.
    bonus_missing: bool


class PaidBonus(BaseModel):
    user: AssigneeRef
    amount: Decimal


class PaidBonuses(BaseModel):
    month: str
    items: list[PaidBonus]


# ---------- leaderboard and own progress ----------


class LeaderboardPeriod(StrEnum):
    TODAY = "today"
    THIS_MONTH = "this_month"
    LAST_MONTH = "last_month"


class LeaderboardEntry(BaseModel):
    user: AssigneeRef
    # 1 is the gold star, 2 silver, 3 bronze. Equal numbers share a place;
    # null without a completed job.
    place: int | None
    completed: int
    # The day's target (today) or the month's target reached.
    target_met: bool
    # Days of the month in first place (days that are over).
    gold_stars: int
    # Always null since 27 Dec 2026 (owner): what someone was paid is no
    # longer shown to colleagues.
    bonus_paid: Decimal | None = None


class DayWinners(BaseModel):
    day: date
    completed: int
    users: list[AssigneeRef]


class Leaderboard(BaseModel):
    period: LeaderboardPeriod
    as_of: date
    date_from: date
    date_to: date
    # Per person: the daily target for today, otherwise the monthly target.
    target: int
    items: list[LeaderboardEntry]
    # Who won the last gold star (only with period=today).
    last_winners: DayWinners | None
    # Always null since 27 Dec 2026, like bonus_paid.
    latest_bonuses: PaidBonuses | None = None


class MonthResult(BaseModel):
    month: str
    completed: int
    monthly_target: int
    bonus: BonusState


class MyPerformance(BaseModel):
    """The signed-in person's own progress."""

    as_of: date
    # Days left in the month, today included.
    days_left: int
    targets: Targets
    completed_today: int
    completed_this_month: int
    target_days: int
    gold_stars: int
    bonus: BonusState
    last_month: MonthResult


# ---------- every employee (admins) ----------


class EmployeeStatus(BaseModel):
    user: AssigneeRef
    # False: left, or is an admin now; their finished jobs of the month stay.
    is_active: bool
    # Null when the month shown is over.
    completed_today: int | None
    completed: int
    place: int | None
    # Days on which the daily target was reached, of the days worked.
    target_days: int
    days_worked: int
    gold_stars: int
    last_finished_at: datetime | None
    # Now, whatever month is shown.
    pending: int
    overdue: int
    follow_ups_due: int
    bonus: BonusState
    # Null for an employee looking at their own page.
    pay: PayState | None = None


class BonusDue(BaseModel):
    user: AssigneeRef
    month: str
    completed: int
    monthly_target: int
    calculated_amount: Decimal | None


class EmployeesOverview(BaseModel):
    as_of: date
    month: str
    # Days left in the month, today included; null when it is over.
    days_left: int | None
    targets: Targets
    employees: list[EmployeeStatus]
    # Reached the monthly target this month or last month, and no additional
    # incentive paid yet.
    bonuses_due: list[BonusDue]
    # Of the last months that are over, the longest waiting first.
    pays_due: list[PayDue] = []


class DayCount(BaseModel):
    day: date
    completed: int


class JobCheck(StrEnum):
    """Counted jobs an admin may want to look at before paying."""

    # The same service for the same customer (and vehicle, if the job is for
    # one) more than once in the month.
    REPEATED = "repeated"
    # No fee was entered and nothing was paid.
    NO_FEES = "no_fees"


class EmployeeAdminDetails(BaseModel):
    """Only for admins."""

    # Payments they recorded in the month: money received, not profit.
    collected: Decimal
    repeated_jobs: int
    jobs_without_fees: int


class EmployeePerformance(EmployeeStatus):
    as_of: date
    month: str
    days_left: int | None
    targets: Targets
    # Every day of the month up to today.
    days: list[DayCount]
    # Finished jobs of the month that are open again, so not counted.
    open_again: int
    # Null for an employee looking at their own page.
    admin: EmployeeAdminDetails | None
    # What they were paid for the last months, the latest first.
    pays: list[PayRead] = []


class CountedJob(BaseModel):
    job: JobRead
    # When it counts: the first time it was finished (see the rules).
    counted_at: datetime
    # The same service for the same customer (and vehicle) more than once
    # this month.
    # Null for an employee looking at their own page.
    repeated: bool | None


class CountedJobPage(BaseModel):
    items: list[CountedJob]
    total: int
    page: int
    page_size: int
    total_pages: int
