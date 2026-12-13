"""Follow-up reminders (client Phase 4).

A worker maintenance job: every loop, each pending job whose follow-up
time has come gets ONE in-app notification for that follow-up time
("Follow-up due: what is the status of job CSC-...?"), for the first
person actively assigned to it (by when they were assigned), or for its
creator when nobody is assigned. Inactive people are skipped. A new
follow-up time is a new event; a job update, completing or cancelling the
job settles it. Nothing is sent outside the app (no SMS or email).

Deduplicated per (job, follow-up time) whoever the recipient: the event
key holds the job id and the exact follow-up time.
"""

from datetime import UTC, datetime

from sqlalchemy import exists, func, literal, select
from sqlalchemy.orm import Session

from app.models import Customer, Job, JobAssignment, Notification, User
from app.repositories.job_repository import follow_up_due_condition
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


def _recipient():
    """The first active assignee, else the creator if still active."""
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
    key, recipient = _event_key(), _recipient()
    rows = db.execute(
        select(Job, Customer.name, key, recipient)
        .join(Customer, Customer.id == Job.customer_id)
        .where(
            follow_up_due_condition(now),
            recipient.is_not(None),
            # Already announced (to whoever it was then): nothing new.
            ~exists().where(
                Notification.job_id == Job.id, Notification.event_key == key
            ),
        )
        .order_by(Job.follow_up_at, Job.id)
        .limit(BATCH)
    ).all()
    created = 0
    for job, customer_name, event_key, user_id in rows:
        created += notification_service.follow_up_due(
            db, job, user_id, event_key, customer_name
        )
    return created
