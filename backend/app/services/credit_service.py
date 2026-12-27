"""One finished job, one credit (client change, 25 Dec 2026).

Whom a finished job counts for, and on which day. ``job_service`` calls this
for every status change, under the job's row lock and in its transaction;
the leaderboard, the targets, the incentive and the home page only count what is
decided here, so they always agree.

1. A job counts when it is completed, for one person: the employee who
   finished it. When an admin finishes it, it counts for the employee on the
   job (the one assigned first), and for the admin only if there is none.
2. Opened again, it stops counting until it is completed again.
3. Completed again, it goes back to the same person and the same day, as
   long as that person is still on the job. So opening old jobs again never
   adds to today or to this month, and nobody can take over a colleague's
   finished job. Opened again on the very day it was finished, it was a
   slip: it counts on the day it is really finished.
4. If the job was handed to someone else in between, it counts for whoever
   finishes it, on that day.
5. Once the additional incentive for a month was paid, that month's jobs stay
   in it: a job that earned one never counts for another month or person.
"""

from datetime import date, datetime
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Job, JobCredit, User
from app.repositories import job_repository
from app.repositories import performance_repository as repo
from app.repositories.readiness_repository import BUSINESS_TIMEZONE
from app.services import target_service

EMPLOYEE = "employee"


def _day(moment: datetime) -> date:
    return moment.astimezone(ZoneInfo(BUSINESS_TIMEZONE)).date()


def _now(db: Session) -> datetime:
    """The transaction's time, the same as in the job's status history."""
    return db.scalar(select(func.now()))


def job_finished(db: Session, job: Job, actor: User) -> None:
    """The job was just completed by ``actor`` (caller commits)."""
    now = _now(db)
    credit = repo.credit_of(db, job.id)
    if credit is None:
        person = _whose(db, job, actor)
        credit = JobCredit(
            job_id=job.id,
            user_id=person.id,
            as_employee=person.role == EMPLOYEE,
            counted_at=now,
        )
        db.add(credit)
    else:
        _finished_again(db, job, actor, credit, now)
    db.flush()
    if credit.as_employee:
        target_service.check_reached(db, credit.user_id, _day(credit.counted_at))


def _whose(
    db: Session, job: Job, actor: User, earlier: JobCredit | None = None
) -> User:
    """Whom the finished job counts for."""
    if (
        earlier is not None
        and earlier.as_employee
        and job_repository.is_actively_assigned(db, job.id, earlier.user_id)
    ):
        return db.get(User, earlier.user_id)
    if actor.role == EMPLOYEE:
        return actor
    return repo.first_employee_on(db, job.id) or actor


def _finished_again(
    db: Session, job: Job, actor: User, credit: JobCredit, now: datetime
) -> None:
    opened_at, credit.reopened_at = credit.reopened_at, None
    counted_on = _day(credit.counted_at)
    if credit.as_employee and repo.paid_bonus(
        db, credit.user_id, target_service.month_of(counted_on)
    ):
        return
    person = _whose(db, job, actor, credit)
    if person.id == credit.user_id:
        # The same day as before, unless it was opened again that very day.
        if opened_at is not None and _day(opened_at) <= counted_on:
            credit.counted_at = now
        return
    credit.user_id = person.id
    credit.as_employee = person.role == EMPLOYEE
    credit.counted_at = now


def job_reopened(db: Session, job: Job) -> None:
    """The completed job is open again: it stops counting (caller commits)."""
    credit = repo.credit_of(db, job.id)
    if credit is not None and credit.reopened_at is None:
        credit.reopened_at = _now(db)
        db.flush()
