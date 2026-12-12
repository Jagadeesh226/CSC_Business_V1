"""Customer birthdays (client Phase 2).

- Listing: customers whose birthday (month and day) falls on a date, by
  default today in the centre's calendar (Asia/Kolkata). Birthdays on
  29 February are shown on 28 February in years without one. Any signed-in
  user may list them, as they may see every customer.
- Greeting: one admin-editable WhatsApp message with a ``{name}``
  placeholder. Each listed customer with a valid Indian mobile number gets
  a wa.me link with the message filled in; opening it sends nothing.
- Daily: one in-app notification per active user, "N customers have a
  birthday today", once a day and only when N > 0. Nothing is sent to
  customers automatically (no SMS or email).
"""

import calendar
from datetime import date

from sqlalchemy import extract, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.whatsapp import link, whatsapp_number
from app.models import AppSetting, Customer, DailyRun, Notification, User
from app.repositories.readiness_repository import business_today
from app.schemas.birthday import (
    NAME_PLACEHOLDER,
    BirthdayCustomer,
    BirthdayGreetingRead,
    BirthdayGreetingUpdate,
    BirthdayListResponse,
)
from app.schemas.job import AssigneeRef
from app.services import audit_service

GREETING_KEY = "birthday_greeting"
DAILY_JOB = "birthday_notifications"
KIND = "birthdays"


def default_greeting() -> str:
    return (
        f"Happy birthday, {NAME_PLACEHOLDER}! Best wishes from "
        f"{get_settings().centre_name}."
    )


# ---------- greeting ----------


def _greeting_read(db: Session, row: AppSetting | None) -> BirthdayGreetingRead:
    editor = db.get(User, row.updated_by) if row and row.updated_by else None
    return BirthdayGreetingRead(
        template=row.value if row else default_greeting(),
        is_default=row is None,
        updated_at=row.updated_at if row else None,
        updated_by=AssigneeRef.model_validate(editor) if editor else None,
    )


def greeting_template(db: Session) -> str:
    row = db.get(AppSetting, GREETING_KEY)
    return row.value if row else default_greeting()


def get_greeting(db: Session) -> BirthdayGreetingRead:
    return _greeting_read(db, db.get(AppSetting, GREETING_KEY))


def set_greeting(
    db: Session, data: BirthdayGreetingUpdate, actor: User
) -> BirthdayGreetingRead:
    """Admins only (checked by the route). Audited by key and length; the
    text itself is no personal data but is not copied into the audit log."""
    db.execute(
        insert(AppSetting)
        .values(key=GREETING_KEY, value=data.template, updated_by=actor.id)
        .on_conflict_do_update(
            index_elements=[AppSetting.key],
            set_={
                "value": data.template,
                "updated_by": actor.id,
                "updated_at": func.now(),
            },
        )
    )
    audit_service.record(
        db,
        action="setting_updated",
        entity_type="setting",
        entity_id=None,
        user_id=actor.id,
        details={"key": GREETING_KEY, "length": len(data.template)},
    )
    db.commit()
    db.expire_all()
    return get_greeting(db)


def greeting_for(template: str, name: str) -> str:
    # Plain replacement: other braces in the admin's text stay as written.
    return template.replace(NAME_PLACEHOLDER, name)


# ---------- listing ----------


def _on_date_condition(on: date):
    month = extract("month", Customer.date_of_birth)
    day = extract("day", Customer.date_of_birth)
    same_day = (month == on.month) & (day == on.day)
    if on.month == 2 and on.day == 28 and not calendar.isleap(on.year):
        # No 29 February this year: those birthdays are kept on the 28th.
        return or_(same_day, (month == 2) & (day == 29))
    return same_day


def birthday_customers(db: Session, on: date) -> list[Customer]:
    return list(
        db.scalars(
            select(Customer)
            .where(
                Customer.date_of_birth.is_not(None),
                # Born before that year: a first birthday at least.
                extract("year", Customer.date_of_birth) < on.year,
                _on_date_condition(on),
            )
            .order_by(Customer.name, Customer.id)
        )
    )


def list_birthdays(db: Session, on: date | None = None) -> BirthdayListResponse:
    on = on or business_today(db)
    template = greeting_template(db)
    items = []
    for customer in birthday_customers(db, on):
        number = whatsapp_number(customer.phone)
        items.append(
            BirthdayCustomer(
                id=customer.id,
                name=customer.name,
                phone=customer.phone,
                date_of_birth=customer.date_of_birth,
                age=on.year - customer.date_of_birth.year,
                whatsapp_url=link(number, greeting_for(template, customer.name))
                if number
                else None,
            )
        )
    return BirthdayListResponse(on=on, items=items)


# ---------- daily notification ----------


def _message(count: int) -> str:
    if count == 1:
        return "1 customer has a birthday today"
    return f"{count} customers have a birthday today"


def run_daily(db: Session) -> int:
    """Maintenance job: once per business day, tell every active user how
    many customers have a birthday today (nothing when none). Returns how
    many notifications were created."""
    today = business_today(db)
    if not db.scalar(select(func.pg_try_advisory_xact_lock(func.hashtext(DAILY_JOB)))):
        return 0  # another worker is doing it right now
    count = len(birthday_customers(db, today))
    if count == 0:
        # Not claimed (review N-7): a customer added later today with
        # today's birthday is still announced on a later loop.
        return 0
    claimed = db.scalar(
        insert(DailyRun)
        .values(name=DAILY_JOB, business_date=today)
        .on_conflict_do_nothing()
        .returning(DailyRun.name)
    )
    if claimed is None:
        return 0
    created = 0
    for user_id in db.scalars(
        select(User.id).where(User.is_active.is_(True)).order_by(User.id)
    ):
        inserted = db.scalar(
            insert(Notification)
            .values(
                user_id=user_id,
                kind=KIND,
                event_key=f"{KIND}:{today.isoformat()}",
                title="Customer birthdays today",
                body=_message(count),
            )
            .on_conflict_do_nothing(constraint="uq_notifications_event")
            .returning(Notification.id)
        )
        created += inserted is not None
    return created
