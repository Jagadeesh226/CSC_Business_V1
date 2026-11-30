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
  email's failures. ``python -m app.cli unlock-login`` clears an email or
  an address from the server, for when no admin can sign in.

Addresses are normalised: an IPv4 address written in IPv6 form counts as
itself, and IPv6 addresses count per /64 network (one connection usually
holds a whole /64). Anything that is not an address is not counted per
address (the per-email limit still applies).

Times come from the database clock. Checks for one email, and the counting
for one address, run under transaction-level advisory locks, so parallel
guesses cannot overshoot unnoticed.
"""

import ipaddress
import math
from datetime import datetime, timedelta

from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.models import LoginFailure
from app.services.errors import TooManyAttemptsError

# Stands in for the email on failures whose email lockout was ended; no real
# email key is ever empty, so these rows only count per address.
CLEARED = ""


def email_key(email: str) -> str:
    return email.strip().lower()[:320]


def address_key(host: str | None) -> str | None:
    """The address a failure is counted against, or None when ``host`` is
    not an IP address (e.g. a test client or a malformed proxy header)."""
    if not host:
        return None
    try:
        address = ipaddress.ip_address(host.strip())
    except ValueError:
        return None
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped is not None:
            return str(address.ipv4_mapped)
        return str(ipaddress.ip_network(f"{address}/64", strict=False))
    return str(address)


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
    """Count one failure; says whether it just locked the email or address.
    The caller holds the email's lock; the address is locked here, so each
    count is exact and a lockout is reported exactly once."""
    settings = get_settings()
    if client_ip:
        db.execute(
            select(func.pg_advisory_xact_lock(func.hashtext("login-ip:" + client_ip)))
        )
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
    """End the email's lockout. The failures stay counted against their
    network address: unlocking someone's email must not forgive an attacker."""
    return db.execute(
        update(LoginFailure)
        .where(LoginFailure.email_key == key)
        .values(email_key=CLEARED)
    ).rowcount


def clear_address(db: Session, address: str) -> int:
    """End the address's lockout; the failures stay counted per email."""
    return db.execute(
        update(LoginFailure)
        .where(LoginFailure.client_ip == address)
        .values(client_ip=None)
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
