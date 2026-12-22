from datetime import datetime

from sqlalchemy import ColumnElement, Subquery, exists, func, literal, or_, select
from sqlalchemy.orm import Session

from app.models import Customer, Job, JobAssignment, Vehicle
from app.repositories import vehicle_repository
from app.schemas.job import FINAL_STATUSES

VISIT_WINDOW_DAYS = 365


def visits_subquery(customer_ids: list[int] | None = None) -> Subquery:
    """Per customer with jobs: (customer_id, visit_count, last_visit_at).

    visit_count: jobs created in the last 365 days; last_visit_at: the
    latest job's creation time. Cancelled jobs count for neither. Uses the
    jobs(customer_id, created_at) index.

    Intentionally NOT limited to the viewer's jobs (owner decision, 13 Dec
    2026; review S-2): a visit is the customer's visit to the office,
    whoever served them. Unlike balance_due, which follows job access."""
    since = func.now() - func.make_interval(0, 0, 0, VISIT_WINDOW_DAYS)
    stmt = select(
        Job.customer_id.label("customer_id"),
        func.count(Job.id).filter(Job.created_at >= since).label("visit_count"),
        func.max(Job.created_at).label("last_visit_at"),
    ).where(Job.status != "cancelled")
    if customer_ids is not None:
        stmt = stmt.where(Job.customer_id.in_(customer_ids))
    return stmt.group_by(Job.customer_id).subquery("visits")


def visit_stats(
    db: Session, customer_ids: list[int]
) -> dict[int, tuple[int, datetime | None]]:
    """{customer id: (visit_count, last_visit_at)}; customers with no jobs
    are left out."""
    if not customer_ids:
        return {}
    visits = visits_subquery(customer_ids)
    return {
        row.customer_id: (int(row.visit_count), row.last_visit_at)
        for row in db.execute(select(visits))
    }


def _extra_columns(visible_to: int | None):
    """(open_job_count, vehicle_registration) for the customer in the
    enclosing query, as correlated scalar subqueries.

    open_job_count: jobs not yet completed or cancelled; for an employee
    (``visible_to``) only jobs they are actively assigned to, as with
    balance_due. vehicle_registration: the registration number, as shown,
    of the most recently added active vehicle (for an employee, among the
    vehicles they may see); None when there is none."""
    job_conditions = [
        Job.customer_id == Customer.id,
        Job.status.not_in(FINAL_STATUSES),
    ]
    if visible_to is not None:
        job_conditions.append(
            exists().where(
                JobAssignment.job_id == Job.id,
                JobAssignment.user_id == visible_to,
                JobAssignment.unassigned_at.is_(None),
            )
        )
    open_jobs = (
        select(func.count(Job.id))
        .where(*job_conditions)
        .correlate(Customer)
        .scalar_subquery()
    )
    vehicle_conditions = [
        Vehicle.customer_id == Customer.id,
        Vehicle.is_active.is_(True),
    ]
    if visible_to is not None:
        vehicle_conditions.append(vehicle_repository.visible_to(visible_to))
    latest_vehicle = (
        select(Vehicle.registration_number)
        .where(*vehicle_conditions)
        .order_by(Vehicle.created_at.desc(), Vehicle.id.desc())
        .limit(1)
        .correlate(Customer)
        .scalar_subquery()
    )
    return open_jobs, latest_vehicle


def list_extras(
    db: Session, customer_ids: list[int], visible_to: int | None
) -> dict[int, tuple[int, str | None]]:
    """{customer id: (open_job_count, vehicle_registration)} for these
    customers, in one query (see ``_extra_columns``)."""
    if not customer_ids:
        return {}
    open_jobs, latest_vehicle = _extra_columns(visible_to)
    return {
        row.id: (int(row.open_jobs or 0), row.registration)
        for row in db.execute(
            select(
                Customer.id,
                open_jobs.label("open_jobs"),
                latest_vehicle.label("registration"),
            ).where(Customer.id.in_(customer_ids))
        )
    }


def get_customer(db: Session, customer_id: int) -> Customer | None:
    return db.get(Customer, customer_id)


def add_customer(db: Session, customer: Customer) -> Customer:
    db.add(customer)
    db.flush()
    return customer


def _phone_digits():
    return func.regexp_replace(func.coalesce(Customer.phone, ""), r"\D", "", "g")


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def search_conditions(
    *,
    name_query: str | None,
    phone_digits: str | None,
    registration_key: str | None = None,
    vehicles_visible_to: int | None = None,
) -> list[ColumnElement[bool]]:
    """Search either by name or by phone digits, never both at once. A name
    query that looks like a registration number also finds the customers
    owning a matching vehicle."""
    conditions: list[ColumnElement[bool]] = []
    if name_query:
        by_name = Customer.name.ilike(f"%{_escape_like(name_query)}%", escape="\\")
        if registration_key:
            vehicle_match = [
                Vehicle.customer_id == Customer.id,
                Vehicle.registration_key.like(
                    f"%{_escape_like(registration_key)}%", escape="\\"
                ),
            ]
            if vehicles_visible_to is not None:
                vehicle_match.append(vehicle_repository.visible_to(vehicles_visible_to))
            by_vehicle = exists().where(*vehicle_match)
            conditions.append(or_(by_name, by_vehicle))
        else:
            conditions.append(by_name)
    elif phone_digits:
        if len(phone_digits) >= 10:
            # A full number: compare the last 10 digits, ignoring +91 or 0.
            conditions.append(func.right(_phone_digits(), 10) == phone_digits[-10:])
        else:
            conditions.append(_phone_digits().like(f"%{phone_digits}%"))
    return conditions


def list_customers(
    db: Session,
    *,
    offset: int,
    limit: int,
    name_query: str | None,
    phone_digits: str | None,
    registration_key: str | None = None,
    vehicles_visible_to: int | None = None,
    sort: str = "regular",
    extras_visible_to: int | None = None,
) -> tuple[list[tuple[Customer, int, datetime | None, int, str | None]], int]:
    """One page of customers with their visit numbers, open jobs and latest
    vehicle, in one query: [(customer, visit_count, last_visit_at,
    open_job_count, vehicle_registration)] and the total.
    ``extras_visible_to``: the employee whose access limits open jobs and
    vehicles (None for admins; see ``_extra_columns``).

    Orders: ``regular`` (default) most visits in the last year first, then
    the latest visit (customers never seen last), name, id; ``name``;
    ``recent`` newest customer first."""
    conditions = search_conditions(
        name_query=name_query,
        phone_digits=phone_digits,
        registration_key=registration_key,
        vehicles_visible_to=vehicles_visible_to,
    )
    total = db.scalar(select(func.count()).select_from(Customer).where(*conditions))
    visits = visits_subquery()
    visit_count = func.coalesce(visits.c.visit_count, 0)
    if sort == "name":
        order = (Customer.name, Customer.id)
    elif sort == "recent":
        order = (Customer.created_at.desc(), Customer.id.desc())
    else:
        order = (
            visit_count.desc(),
            visits.c.last_visit_at.desc().nulls_last(),
            Customer.name,
            Customer.id,
        )
    open_jobs, latest_vehicle = _extra_columns(extras_visible_to)
    rows = db.execute(
        select(Customer, visit_count, visits.c.last_visit_at, open_jobs, latest_vehicle)
        .outerjoin(visits, visits.c.customer_id == Customer.id)
        .where(*conditions)
        .order_by(*order)
        .offset(offset)
        .limit(limit)
    ).all()
    return [
        (c, int(n), last, int(jobs or 0), registration)
        for c, n, last, jobs, registration in rows
    ], int(total or 0)


def comparable_name(value) -> ColumnElement[str]:
    """A name as compared for duplicates: lower case, spaces collapsed and
    trimmed, all done by PostgreSQL on both sides so they always agree."""
    return func.lower(func.btrim(func.regexp_replace(value, r"\s+", " ", "g")))


def find_possible_duplicates(
    db: Session,
    *,
    name: str,
    phone_last10: str | None,
    exclude_id: int,
    limit: int = 10,
) -> list[Customer]:
    matches: list[ColumnElement[bool]] = [
        comparable_name(Customer.name) == comparable_name(literal(name))
    ]
    if phone_last10:
        matches.append(func.right(_phone_digits(), 10) == phone_last10)
    return list(
        db.scalars(
            select(Customer)
            .where(or_(*matches), Customer.id != exclude_id)
            .order_by(Customer.id)
            .limit(limit)
        )
    )
