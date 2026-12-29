"""Follow-up reminders (client Phase 4).

A worker maintenance job: every loop, each pending job whose follow-up
time has come gets ONE in-app notification for that follow-up time
("Follow-up due: what is the status of job CSC-...?"), for the first
person actively assigned to it (by when they were assigned), or for its
creator when nobody is assigned. Inactive people are skipped; when that
leaves nobody, the admins are told (audit, 29 Dec 2026). A new
follow-up time is a new event; a job update, completing or cancelling the
job settles it. Nothing is sent outside the app (no SMS or email).

A pending job whose due date has passed without a single follow-up asked for
(nobody wrote a remark) is announced the same way, once per due date: before,
it was only on Home and in the lists.

The event key holds the job id and the exact follow-up time. One reminder
per person and key; when the recipient changes (taken off the job,
deactivated) after being told, the new recipient is told too.
"""

from collections.abc import Callable
from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo

from sqlalchemy import and_, exists, func, literal, or_, select
from sqlalchemy.orm import Session, aliased

from app.models import Customer, Job, JobAssignment, Notification, User
from app.repositories.job_repository import follow_up_due_condition
from app.repositories.readiness_repository import BUSINESS_TIMEZONE
from app.services import notification_service

LOCK_NAME = "follow_up_reminders"
# Jobs handled per worker loop; the rest follow on the next loops.
BATCH = 200


def _event_key():
    # e.g. follow_up_due:42:20261213043000000000 (UTC, microseconds).
    return func.concat(
        literal("follow_up_due:"),
        Job.id,
        literal(":"),
        func.to_char(func.timezone("UTC", Job.follow_up_at), "YYYYMMDDHH24MISSUS"),
    )


def _overdue_key():
    # e.g. job_overdue:42:2026-12-26
    return func.concat(
        literal(notification_service.overdue_key(None)),
        Job.id,
        literal(":"),
        func.to_char(Job.due_date, "YYYY-MM-DD"),
    )


def overdue_unasked_condition(today: date):
    """Pending jobs past their due date that never had a follow-up time."""
    return and_(
        Job.status == "pending", Job.due_date < today, Job.follow_up_at.is_(None)
    )


def _recipient():
    """The first active assignee, else the creator if still active; null when
    there is neither."""
    assignee = (
        select(JobAssignment.user_id)
        .join(User, User.id == JobAssignment.user_id)
        .where(
            JobAssignment.job_id == Job.id,
            JobAssignment.unassigned_at.is_(None),
            User.is_active.is_(True),
        )
        .order_by(JobAssignment.assigned_at, JobAssignment.id)
        .limit(1)
        .scalar_subquery()
    )
    creator = (
        select(User.id)
        .where(User.id == Job.created_by, User.is_active.is_(True))
        .scalar_subquery()
    )
    return func.coalesce(assignee, creator)


def run(db: Session, now: datetime | None = None) -> int:
    """Create the notifications that are due. Returns how many were made."""
    if not db.scalar(select(func.pg_try_advisory_xact_lock(func.hashtext(LOCK_NAME)))):
        return 0  # another worker is doing it right now
    now = now or datetime.now(UTC)
    today = now.astimezone(ZoneInfo(BUSINESS_TIMEZONE)).date()
    return _announce(
        db,
        follow_up_due_condition(now),
        _event_key(),
        Job.follow_up_at,
        notification_service.follow_up_due,
    ) + _announce(
        db,
        overdue_unasked_condition(today),
        _overdue_key(),
        Job.due_date,
        notification_service.job_overdue,
    )


def _announce(db: Session, due, key, oldest_first, tell: Callable[..., bool]) -> int:
    recipient = _recipient()
    person = aliased(User)
    rows = db.execute(
        select(Job, Customer.name, key, person.id)
        .join(Customer, Customer.id == Job.customer_id)
        .join(
            person,
            or_(
                person.id == recipient,
                and_(
                    recipient.is_(None),
                    person.role == "admin",
                    person.is_active.is_(True),
                ),
            ),
        )
        .where(
            due,
            # Already announced for this follow-up time, and either still
            # waiting unread (for whoever has it) or already given to the
            # current recipient: nothing new. When the first recipient is
            # taken off the job or deactivated, their reminder is settled
            # and the follow-up goes to the new recipient (owner decision,
            # 13 Dec 2026); still one per person (uq_notifications_event).
            ~exists().where(
                Notification.job_id == Job.id,
                Notification.event_key == key,
                or_(Notification.read_at.is_(None), Notification.user_id == person.id),
            ),
        )
        .order_by(oldest_first, Job.id, person.id)
        .limit(BATCH)
        # Review S-2: lock the jobs (job rows first, as every writer does).
        # A job being completed or cancelled right now is skipped, and one
        # changed since this statement began is checked again by PostgreSQL,
        # so no reminder is made for a job that has just closed.
        .with_for_update(of=Job, skip_locked=True)
    ).all()
    return sum(
        tell(db, job, user_id, event_key, customer_name)
        for job, customer_name, event_key, user_id in rows
    )
