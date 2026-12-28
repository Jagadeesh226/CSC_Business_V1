from datetime import date

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.models import BusinessCost


def get_for_update(db: Session, cost_id: int) -> BusinessCost | None:
    """A cost that was not removed, locked."""
    return db.scalar(
        select(BusinessCost)
        .where(BusinessCost.id == cost_id, BusinessCost.deleted_at.is_(None))
        .with_for_update()
    )


def in_period(db: Session, first: date, last: date) -> list[BusinessCost]:
    """Costs that count on some day of the period, by name."""
    first_month = first.replace(day=1)
    return list(
        db.scalars(
            select(BusinessCost)
            .where(
                BusinessCost.deleted_at.is_(None),
                or_(
                    BusinessCost.day.between(first, last),
                    and_(
                        BusinessCost.from_month <= last,
                        or_(
                            BusinessCost.until_month.is_(None),
                            BusinessCost.until_month >= first_month,
                        ),
                    ),
                ),
            )
            .order_by(func.lower(BusinessCost.name), BusinessCost.id)
        )
    )
