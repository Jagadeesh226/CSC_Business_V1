"""Counts for the dashboard (Phase 6.0). Dates are the centre's calendar
(India); ``visible_to`` limits everything to an employee's jobs."""

from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import ColumnElement, and_, func, select
from sqlalchemy.orm import Session, aliased

from app.models import Customer, Job, JobAssignment, JobStatusHistory, User
from app.repositories.job_repository import _actively_assigned, follow_up_due_condition
from app.repositories.readiness_repository import BUSINESS_TIMEZONE
from app.schemas.job import FINAL_STATUSES


def _local_date(column) -> ColumnElement:
    return func.date(func.timezone(BUSINESS_TIMEZONE, column))


def _start(day: date) -> datetime:
    """The first moment of a day on the centre's calendar."""
    return datetime.combine(day, time.min, ZoneInfo(BUSINESS_TIMEZONE))


def _scope(visible_to: int | None) -> list[ColumnElement[bool]]:
    return [] if visible_to is None else [_actively_assigned(visible_to)]


def job_counts(
    db: Session, today: date, visible_to: int | None, now: datetime
) -> dict[str, int]:
    month_start = today.replace(day=1)
    created = _local_date(Job.created_at)
    is_open = Job.status.not_in(FINAL_STATUSES)

    def count(condition):
        return func.count().filter(condition)

    row = db.execute(
        select(
            count(created == today).label("created_today"),
            count(created >= month_start).label("created_this_month"),
            count(Job.status == "pending").label("pending"),
            count(and_(is_open, Job.due_date < today)).label("overdue"),
            count(and_(is_open, Job.due_date == today)).label("due_today"),
            count(follow_up_due_condition(now)).label("follow_ups_due"),
        )
        .select_from(Job)
        .where(*_scope(visible_to))
    ).one()
    today_start, tomorrow = _start(today), _start(today + timedelta(days=1))
    month_from = _start(month_start)
    completed = _closed_at("completed", month_from)
    cancelled = _closed_at("cancelled", month_from)
    closed = db.execute(
        select(
            count(
                and_(
                    completed.c.closed_at >= today_start,
                    completed.c.closed_at < tomorrow,
                )
            ).label("completed_today"),
            count(completed.c.closed_at >= month_from).label("completed_this_month"),
            count(cancelled.c.closed_at >= month_from).label("cancelled_this_month"),
        )
        .select_from(Job)
        .outerjoin(
            completed,
            and_(completed.c.job_id == Job.id, Job.status == "completed"),
        )
        .outerjoin(
            cancelled,
            and_(cancelled.c.job_id == Job.id, Job.status == "cancelled"),
        )
        .where(*_scope(visible_to))
    ).one()
    return {**row._asdict(), **closed._asdict()}


def _closed_at(status: str, since: datetime):
    """Per job, when it last moved to ``status``. Joined only to jobs whose
    CURRENT status is that one: since completed jobs can be reopened
    (12 Dec 2026), a job counts once, by its latest completion, and a
    reopened job not at all. Only moves from ``since`` on are read (the
    latest one in the period is the latest one, if it is there at all)."""
    return (
        select(
            JobStatusHistory.job_id.label("job_id"),
            func.max(JobStatusHistory.changed_at).label("closed_at"),
        )
        .where(
            JobStatusHistory.new_status == status,
            JobStatusHistory.changed_at >= since,
        )
        .group_by(JobStatusHistory.job_id)
        .subquery()
    )


def workload(db: Session, today: date) -> list[tuple]:
    """(user, open jobs, overdue, completed this month) for active staff.
    Completed: distinct jobs that are completed now, by their latest
    completion."""
    month_start = today.replace(day=1)
    is_open = Job.status.not_in(FINAL_STATUSES)
    completed = _closed_at("completed", _start(month_start))
    done = aliased(Job)
    completed_this_month = (
        select(func.count())
        .select_from(completed)
        .join(done, done.id == completed.c.job_id)
        .join(JobAssignment, JobAssignment.job_id == completed.c.job_id)
        .where(
            JobAssignment.user_id == User.id,
            JobAssignment.unassigned_at.is_(None),
            done.status == "completed",
            completed.c.closed_at >= _start(month_start),
        )
        .scalar_subquery()
    )
    return db.execute(
        select(
            User,
            func.count(Job.id).filter(is_open),
            func.count(Job.id).filter(and_(is_open, Job.due_date < today)),
            completed_this_month,
        )
        .outerjoin(
            JobAssignment,
            and_(
                JobAssignment.user_id == User.id,
                JobAssignment.unassigned_at.is_(None),
            ),
        )
        .outerjoin(Job, Job.id == JobAssignment.job_id)
        .where(User.is_active.is_(True))
        .group_by(User.id)
        .order_by(User.name, User.id)
    ).all()


def unassigned_open(db: Session) -> int:
    return int(
        db.scalar(
            select(func.count())
            .select_from(Job)
            .where(
                Job.status.not_in(FINAL_STATUSES),
                ~select(JobAssignment.id)
                .where(
                    JobAssignment.job_id == Job.id,
                    JobAssignment.unassigned_at.is_(None),
                )
                .exists(),
            )
        )
        or 0
    )


def recent_jobs(db: Session, visible_to: int | None, limit: int = 10) -> list[tuple]:
    last_change = (
        select(func.max(JobStatusHistory.changed_at))
        .where(JobStatusHistory.job_id == Job.id)
        .scalar_subquery()
    )
    activity = func.greatest(Job.created_at, func.coalesce(last_change, Job.created_at))
    return db.execute(
        select(Job, Customer.name, activity.label("last_activity_at"))
        .join(Customer, Customer.id == Job.customer_id)
        .where(*_scope(visible_to))
        .order_by(activity.desc(), Job.id.desc())
        .limit(limit)
    ).all()
