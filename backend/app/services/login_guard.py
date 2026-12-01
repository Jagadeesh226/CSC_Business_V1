"""Sign-in lockout (Phase 6.7; owner decisions 2026-11-30 and 2026-12-01).

Failed sign-ins in the last LOGIN_WINDOW_MINUTES (15) are counted three ways:

- per email *and* network address: LOGIN_MAX_FAILURES_PER_EMAIL_ADDRESS (5)
  locks that email from that address only, so someone guessing a staff
  member's password from elsewhere does not lock them out at the centre;
- per email from all addresses: LOGIN_MAX_FAILURES_PER_EMAIL (20) locks the
  email everywhere (guessing spread over many addresses);
- per address: LOGIN_MAX_FAILURES_PER_IP (100) refuses that address for any
  email (high enough for an office sharing one address).

A lock lasts until the oldest of the counted failures is a full window old.
Unknown emails lock the same way, so a lockout never shows whether an
account exists.
- While locked, the password is not even checked (a correct one is refused
  too); refused attempts are not counted, so a lock always ends.
- A successful sign-in clears the email's failures from that address only
  (staff signing in at the centre must not reset an attacker's count
  elsewhere). An admin unlock, a password reset or
  ``python -m app.cli unlock-login --email`` clears all of the email's
  failures; ``--address`` clears an address, for when no admin can sign in.

Addresses are normalised: an IPv4 address written in IPv6 form counts as
itself, and IPv6 addresses count per /64 network (one connection usually
holds a whole /64). Requests whose address is not an IP address share one
group per email (5 tries) and are not counted per address; the 20-per-email
limit still applies.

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
# Stands in for the address on failures whose address lockout was ended; it
# is never a real address, and it is not the "no address" group (NULL).
CLEARED_ADDRESS = "-"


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


def _locked_until(db: Session, conditions: list, limit: int, now: datetime):
    """When the lock on the failures matching ``conditions`` ends, or None:
    the ``limit``-th most recent of them in the window, plus one window."""
    nth = db.scalar(
        select(LoginFailure.created_at)
        .where(*conditions, LoginFailure.created_at > now - _window())
        .order_by(LoginFailure.created_at.desc())
        .offset(limit - 1)
        .limit(1)
    )
    return nth + _window() if nth is not None else None


def _same_address(client_ip: str | None):
    if client_ip is None:
        return LoginFailure.client_ip.is_(None)
    return LoginFailure.client_ip == client_ip


def lock_for_email(db: Session, key: str) -> None:
    """Serialise sign-ins for one email until the transaction ends."""
    db.execute(select(func.pg_advisory_xact_lock(func.hashtext("login:" + key))))


def check(db: Session, key: str, client_ip: str | None) -> None:
    """Raise TooManyAttemptsError when the email from this address, the
    email everywhere, or the address is locked."""
    settings = get_settings()
    now = db.scalar(select(func.now()))
    by_email = LoginFailure.email_key == key
    locks = [
        _locked_until(
            db,
            [by_email, _same_address(client_ip)],
            settings.login_max_failures_per_email_address,
            now,
        ),
        _locked_until(db, [by_email], settings.login_max_failures_per_email, now),
    ]
    if client_ip:
        locks.append(
            _locked_until(
                db,
                [LoginFailure.client_ip == client_ip],
                settings.login_max_failures_per_ip,
                now,
            )
        )
    ends = [t for t in locks if t is not None and t > now]
    if ends:
        seconds = math.ceil((max(ends) - now).total_seconds())
        raise TooManyAttemptsError(_message(seconds), retry_after=seconds)


def record_failure(db: Session, key: str, client_ip: str | None) -> dict[str, bool]:
    """Count one failure; says which lock it just started. The caller holds
    the email's lock; the address is locked here, so each count is exact and
    a lockout is reported exactly once."""
    settings = get_settings()
    if client_ip:
        db.execute(
            select(func.pg_advisory_xact_lock(func.hashtext("login-ip:" + client_ip)))
        )
    db.execute(insert(LoginFailure).values(email_key=key, client_ip=client_ip))
    since = db.scalar(select(func.now())) - _window()

    def count(*conditions) -> int:
        return db.scalar(
            select(func.count())
            .select_from(LoginFailure)
            .where(*conditions, LoginFailure.created_at > since)
        )

    by_email = LoginFailure.email_key == key
    return {
        "email_address": count(by_email, _same_address(client_ip))
        == settings.login_max_failures_per_email_address,
        "email": count(by_email) == settings.login_max_failures_per_email,
        "address": bool(client_ip)
        and count(LoginFailure.client_ip == client_ip)
        == settings.login_max_failures_per_ip,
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
        .values(client_ip=CLEARED_ADDRESS)
    ).rowcount


def clear_email_at_address(db: Session, key: str, client_ip: str | None) -> int:
    """After a successful sign-in: forget that email's failures from the
    same address only."""
    return db.execute(
        update(LoginFailure)
        .where(LoginFailure.email_key == key, _same_address(client_ip))
        .values(email_key=CLEARED)
    ).rowcount


def locked_until_for(db: Session, emails: list[str]) -> dict[str, datetime]:
    """Email key -> when its latest lock ends, for emails locked right now
    from any address or everywhere (what an admin sees on the Users list)."""
    settings = get_settings()
    keys = {email_key(e) for e in emails}
    if not keys:
        return {}
    now = db.scalar(select(func.now()))
    recent = (
        LoginFailure.email_key.in_(keys),
        LoginFailure.created_at > now - _window(),
    )

    def nth_rows(partition, limit, *extra):
        ranked = (
            select(
                LoginFailure.email_key,
                LoginFailure.created_at,
                func.row_number()
                .over(partition_by=partition, order_by=LoginFailure.created_at.desc())
                .label("n"),
            )
            .where(*recent, *extra)
            .subquery()
        )
        return db.execute(
            select(ranked.c.email_key, ranked.c.created_at).where(ranked.c.n == limit)
        )

    result: dict[str, datetime] = {}
    for partition, limit, extra in (
        (
            [LoginFailure.email_key, LoginFailure.client_ip],
            settings.login_max_failures_per_email_address,
            # failures whose address lock was ended no longer lock a pair
            (func.coalesce(LoginFailure.client_ip, "") != CLEARED_ADDRESS,),
        ),
        ([LoginFailure.email_key], settings.login_max_failures_per_email, ()),
    ):
        for key, at in nth_rows(partition, limit, *extra):
            ends = at + _window()
            if ends > now and ends > result.get(key, now):
                result[key] = ends
    return result


def delete_older_than(db: Session, cutoff: datetime, limit: int) -> int:
    """For the daily clean-up."""
    ids = select(LoginFailure.id).where(LoginFailure.created_at < cutoff).limit(limit)
    return db.execute(delete(LoginFailure).where(LoginFailure.id.in_(ids))).rowcount
