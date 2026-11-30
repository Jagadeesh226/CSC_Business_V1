"""Sign-in lockout (Phase 6.7, owner-approved 2026-11-30).

- An email with LOGIN_MAX_FAILURES_PER_EMAIL (5) failed sign-ins in the last
  LOGIN_WINDOW_MINUTES (15) is locked until the oldest of those failures is
  a full window old. Unknown emails lock the same way, so a lockout never
  shows whether an account exists.
- A network address with LOGIN_MAX_FAILURES_PER_IP (30) failures in the
  window is refused the same way, whatever email it tries.
- While locked, the password is not even checked (a correct one is refused
  too); refused attempts are not counted, so a lock always ends.
- A successful sign-in, an admin unlock or a password reset clears the
  email's failures.

Times come from the database clock. Checks for one email run under a
transaction-level advisory lock, so parallel guesses cannot overshoot.
"""

import math
from datetime import datetime, timedelta

from sqlalchemy import delete, func, insert, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.models import LoginFailure
from app.services.errors import TooManyAttemptsError


def email_key(email: str) -> str:
    return email.strip().lower()[:320]


def _window() -> timedelta:
    return timedelta(minutes=get_settings().login_window_minutes)


def _message(seconds: int) -> str:
    minutes = max(1, math.ceil(seconds / 60))
    unit = "minute" if minutes == 1 else "minutes"
    return (
        f"Too many failed sign-in attempts. Please wait {minutes} {unit} and try again."
    )


def _locked_until(
    db: Session, column, value: str, limit: int, now: datetime
) -> datetime | None:
    """When the lock on ``value`` ends, or None if it is not locked: the
    ``limit``-th most recent failure in the window, plus one window."""
    if not value:
        return None
    nth = db.scalar(
        select(LoginFailure.created_at)
        .where(column == value, LoginFailure.created_at > now - _window())
        .order_by(LoginFailure.created_at.desc())
        .offset(limit - 1)
        .limit(1)
    )
    return nth + _window() if nth is not None else None


def lock_for_email(db: Session, key: str) -> None:
    """Serialise sign-ins for one email until the transaction ends."""
    db.execute(select(func.pg_advisory_xact_lock(func.hashtext("login:" + key))))


def check(db: Session, key: str, client_ip: str | None) -> None:
    """Raise TooManyAttemptsError when the email or address is locked."""
    settings = get_settings()
    now = db.scalar(select(func.now()))
    ends = [
        t
        for t in (
            _locked_until(
                db,
                LoginFailure.email_key,
                key,
                settings.login_max_failures_per_email,
                now,
            ),
            _locked_until(
                db,
                LoginFailure.client_ip,
                client_ip or "",
                settings.login_max_failures_per_ip,
                now,
            ),
        )
        if t is not None and t > now
    ]
    if ends:
        seconds = math.ceil((max(ends) - now).total_seconds())
        raise TooManyAttemptsError(_message(seconds), retry_after=seconds)


def record_failure(db: Session, key: str, client_ip: str | None) -> dict[str, bool]:
    """Count one failure; says whether it just locked the email or address."""
    settings = get_settings()
    db.execute(insert(LoginFailure).values(email_key=key, client_ip=client_ip))
    since = db.scalar(select(func.now())) - _window()
    email_count = db.scalar(
        select(func.count())
        .select_from(LoginFailure)
        .where(LoginFailure.email_key == key, LoginFailure.created_at > since)
    )
    ip_count = (
        db.scalar(
            select(func.count())
            .select_from(LoginFailure)
            .where(LoginFailure.client_ip == client_ip, LoginFailure.created_at > since)
        )
        if client_ip
        else 0
    )
    return {
        "email": email_count == settings.login_max_failures_per_email,
        "address": ip_count == settings.login_max_failures_per_ip,
    }


def clear_email(db: Session, key: str) -> int:
    return db.execute(
        delete(LoginFailure).where(LoginFailure.email_key == key)
    ).rowcount


def locked_until_for(db: Session, emails: list[str]) -> dict[str, datetime]:
    """Email key -> when its lock ends, for the emails locked right now."""
    settings = get_settings()
    keys = {email_key(e) for e in emails}
    if not keys:
        return {}
    now = db.scalar(select(func.now()))
    ranked = (
        select(
            LoginFailure.email_key,
            LoginFailure.created_at,
            func.row_number()
            .over(
                partition_by=LoginFailure.email_key,
                order_by=LoginFailure.created_at.desc(),
            )
            .label("n"),
        )
        .where(
            LoginFailure.email_key.in_(keys),
            LoginFailure.created_at > now - _window(),
        )
        .subquery()
    )
    rows = db.execute(
        select(ranked.c.email_key, ranked.c.created_at).where(
            ranked.c.n == settings.login_max_failures_per_email
        )
    )
    result = {}
    for key, at in rows:
        ends = at + _window()
        if ends > now:
            result[key] = ends
    return result


def delete_older_than(db: Session, cutoff: datetime, limit: int) -> int:
    """For the daily clean-up."""
    ids = select(LoginFailure.id).where(LoginFailure.created_at < cutoff).limit(limit)
    return db.execute(delete(LoginFailure).where(LoginFailure.id.in_(ids))).rowcount
