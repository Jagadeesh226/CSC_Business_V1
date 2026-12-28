"""Other costs of the centre: added, corrected and removed by admins only
(checked by the routes), and audited. How they count is in
``profit_service``."""

from datetime import UTC, date, datetime

from sqlalchemy.orm import Session

from app.models import BusinessCost, User
from app.repositories import cost_repository as repo
from app.repositories.document_repository import users_by_id
from app.repositories.readiness_repository import business_today
from app.schemas.cost import CostKind, CostRead, CostWrite
from app.schemas.job import AssigneeRef
from app.services import audit_service
from app.services.errors import BusinessRuleError, NotFoundError
from app.services.report_service import EARLIEST
from app.services.target_service import chosen_month, month_text

COST_NOT_FOUND = "Cost not found."


def reads(db: Session, costs: list[BusinessCost]) -> list[CostRead]:
    users = users_by_id(db, {c.created_by for c in costs})
    return [
        CostRead(
            id=c.id,
            name=c.name,
            kind=CostKind.ONCE if c.day else CostKind.MONTHLY,
            amount=c.amount,
            date=c.day,
            from_month=month_text(c.from_month) if c.from_month else None,
            until_month=month_text(c.until_month) if c.until_month else None,
            created_by=AssigneeRef.model_validate(users[c.created_by]),
            created_at=c.created_at,
        )
        for c in costs
    ]


def _first_day(month: str | None) -> date | None:
    return date(int(month[:4]), int(month[5:]), 1) if month else None


def _values(db: Session, data: CostWrite) -> dict:
    """What the row holds. A cost cannot start after today: the report only
    counts days that have come."""
    today = business_today(db)
    if data.date is not None and not EARLIEST <= data.date <= today:
        raise BusinessRuleError("Choose today or an earlier day.")
    return {
        "name": data.name,
        "amount": data.amount,
        "day": data.date,
        "from_month": chosen_month(data.from_month, today) if data.from_month else None,
        "until_month": _first_day(data.until_month),
    }


def _audit(
    db: Session, action: str, cost: BusinessCost, actor: User, details: dict
) -> None:
    audit_service.record(
        db,
        action=action,
        entity_type="business_cost",
        entity_id=cost.id,
        user_id=actor.id,
        details=details,
    )


def add(db: Session, data: CostWrite, actor: User) -> CostRead:
    values = _values(db, data)
    cost = BusinessCost(**values, created_by=actor.id)
    db.add(cost)
    db.flush()
    _audit(db, "cost_added", cost, actor, values)
    db.commit()
    return reads(db, [cost])[0]


def _standing(db: Session, cost_id: int) -> BusinessCost:
    cost = repo.get_for_update(db, cost_id)
    if cost is None:
        raise NotFoundError(COST_NOT_FOUND)
    return cost


def change(db: Session, cost_id: int, data: CostWrite, actor: User) -> CostRead:
    """Corrects the whole cost, in every month it counts."""
    cost = _standing(db, cost_id)
    values = _values(db, data)
    before = {key: getattr(cost, key) for key in values}
    changed = {
        key: {"from": before[key], "to": value}
        for key, value in values.items()
        if before[key] != value
    }
    if changed:
        for key, value in values.items():
            setattr(cost, key, value)
        _audit(db, "cost_changed", cost, actor, changed)
        db.commit()
    return reads(db, [cost])[0]


def remove(db: Session, cost_id: int, actor: User) -> None:
    """It stops counting, also in the past. The row stays."""
    cost = _standing(db, cost_id)
    cost.deleted_at = datetime.now(UTC)
    cost.deleted_by = actor.id
    _audit(
        db,
        "cost_removed",
        cost,
        actor,
        {"name": cost.name, "amount": cost.amount},
    )
    db.commit()
