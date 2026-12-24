"""Counts for the dashboard (Phase 6.0). Dates are the centre's calendar
(India); ``visible_to`` limits everything to an employee's jobs."""

from datetime import date, datetime, timedelta

from sqlalchemy import ColumnElement, and_, func, select
from sqlalchemy.orm import Session

from app.models import (
    Customer,
    Job,
    JobAssignment,
    JobCredit,
    JobStatusHistory,
    User,
)
from app.repositories.job_repository import _actively_assigned, follow_up_due_condition
from app.repositories.readiness_repository import day_start, local_date
from app.schemas.job import FINAL_STATUSES


def _scope(visible_to: int | None) -> list[ColumnElement[bool]]:
    return [] if visible_to is None else [_actively_assigned(visible_to)]


def job_counts(
    db: Session, today: date, visible_to: int | None, now: datetime
) -> dict[str, int]:
    month_start = today.replace(day=1)
    created = local_date(Job.created_at)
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
    month_from = day_start(month_start)
    cancelled = _cancelled_since(month_from)
    cancelled_this_month = db.scalar(
        select(func.count())
        .select_from(Job)
        .join(cancelled, cancelled.c.job_id == Job.id)
        .where(Job.status == "cancelled", *_scope(visible_to))
    )
    finished = [JobCredit.reopened_at.is_(None), JobCredit.counted_at >= month_from]
    if visible_to is not None:
        finished.append(JobCredit.user_id == visible_to)
    completed = db.execute(
        select(
            count(_counted_on(today)).label("completed_today"),
            func.count().label("completed_this_month"),
        )
        .select_from(JobCredit)
        .where(*finished)
    ).one()
    return {
        **row._asdict(),
        **completed._asdict(),
        "cancelled_this_month": int(cancelled_this_month or 0),
    }


def _counted_on(day: date) -> ColumnElement[bool]:
    return and_(
        JobCredit.counted_at >= day_start(day),
        JobCredit.counted_at < day_start(day + timedelta(days=1)),
    )


def _cancelled_since(since: datetime):
    """Jobs moved to cancelled from ``since`` on."""
    return (
        select(JobStatusHistory.job_id.label("job_id"))
        .where(
            JobStatusHistory.new_status == "cancelled",
            JobStatusHistory.changed_at >= since,
        )
        .group_by(JobStatusHistory.job_id)
        .subquery()
    )


def workload(db: Session, today: date) -> list[tuple]:
    """(user, open jobs, overdue, completed today, completed this month) for
    active staff. Completed jobs are the person's credits (one per job), the
    same numbers as on the leaderboard."""
    is_open = Job.status.not_in(FINAL_STATUSES)
    done = (
        select(
            JobCredit.user_id.label("user_id"),
            func.count().filter(_counted_on(today)).label("today"),
            func.count().label("month"),
        )
        .where(
            JobCredit.reopened_at.is_(None),
            JobCredit.counted_at >= day_start(today.replace(day=1)),
        )
        .group_by(JobCredit.user_id)
        .subquery()
    )
    return db.execute(
        select(
            User,
            func.count(Job.id).filter(is_open),
            func.count(Job.id).filter(and_(is_open, Job.due_date < today)),
            func.coalesce(done.c.today, 0),
            func.coalesce(done.c.month, 0),
        )
        .outerjoin(
            JobAssignment,
            and_(
                JobAssignment.user_id == User.id,
                JobAssignment.unassigned_at.is_(None),
            ),
        )
        .outerjoin(Job, Job.id == JobAssignment.job_id)
        .outerjoin(done, done.c.user_id == User.id)
        .where(User.is_active.is_(True))
        .group_by(User.id, done.c.today, done.c.month)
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
