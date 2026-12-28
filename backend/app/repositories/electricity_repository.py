from sqlalchemy import ColumnElement, exists, func, or_, select
from sqlalchemy.orm import Session

from app.models import ElectricityBill, ElectricityLookup, User


def visible_to(user_id: int) -> ColumnElement[bool]:
    """Bills this person looked up themselves."""
    return exists().where(
        ElectricityLookup.bill_id == ElectricityBill.id,
        ElectricityLookup.requested_by == user_id,
    )


def conditions(
    viewer: User, is_admin: bool, *, state: str, search: str | None
) -> list[ColumnElement[bool]]:
    found = [ElectricityBill.removed_at.is_(None)]
    if not is_admin:
        found.append(visible_to(viewer.id))
    if state == "to_pay":
        found.append(ElectricityBill.paid_at.is_(None))
    elif state == "paid":
        found.append(ElectricityBill.paid_at.is_not(None))
    words = " ".join((search or "").split())
    if words:
        found.append(
            or_(
                ElectricityBill.name.icontains(words, autoescape=True),
                ElectricityBill.contract_account.contains(words, autoescape=True),
                ElectricityBill.bill_no.icontains(words, autoescape=True),
            )
        )
    return found


def order(state: str):
    if state == "to_pay":
        return (ElectricityBill.due_date.asc().nulls_last(), ElectricityBill.id)
    return (ElectricityBill.created_at.desc(), ElectricityBill.id.desc())


def count(db: Session, where) -> int:
    return db.scalar(select(func.count()).select_from(ElectricityBill).where(*where))


def page(db: Session, where, state: str, *, offset: int, limit: int):
    return db.scalars(
        select(ElectricityBill)
        .where(*where)
        .order_by(*order(state))
        .offset(offset)
        .limit(limit)
    ).all()


def lock(db: Session, bill_id: int) -> ElectricityBill | None:
    return db.scalar(
        select(ElectricityBill)
        .where(ElectricityBill.id == bill_id, ElectricityBill.removed_at.is_(None))
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def lock_lookup(db: Session, lookup_id: int) -> ElectricityLookup | None:
    return db.scalar(
        select(ElectricityLookup)
        .where(ElectricityLookup.id == lookup_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def people_of(db: Session, bill_id: int) -> list[int]:
    """Who is told about a bill: every active admin, and the active people
    who looked it up."""
    looked_up = exists().where(
        ElectricityLookup.bill_id == bill_id, ElectricityLookup.requested_by == User.id
    )
    return list(
        db.scalars(
            select(User.id)
            .where(User.is_active.is_(True), or_(User.role == "admin", looked_up))
            .order_by(User.id)
        )
    )
