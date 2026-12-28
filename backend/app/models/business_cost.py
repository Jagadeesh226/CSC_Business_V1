from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Numeric,
    String,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class BusinessCost(Base):
    """What running the centre costs besides salaries (electricity, internet,
    rent), typed by an admin for the profit report. Either once, on ``day``,
    or every month from ``from_month`` on. Never erased: removing marks it."""

    __tablename__ = "business_costs"
    __table_args__ = (
        CheckConstraint("amount > 0", name="ck_business_costs_amount"),
        CheckConstraint(
            "(day IS NULL) <> (from_month IS NULL)", name="ck_business_costs_when"
        ),
        CheckConstraint(
            "EXTRACT(DAY FROM from_month) = 1 AND EXTRACT(DAY FROM until_month) = 1",
            name="ck_business_costs_months",
        ),
        CheckConstraint(
            "until_month IS NULL OR until_month >= from_month",
            name="ck_business_costs_until",
        ),
        Index(
            "ix_business_costs_standing",
            "day",
            "from_month",
            postgresql_where=text("deleted_at IS NULL"),
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    # Once, or for each month.
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    day: Mapped[date | None] = mapped_column(Date)
    # First days of months; without ``until_month`` it goes on.
    from_month: Mapped[date | None] = mapped_column(Date)
    until_month: Mapped[date | None] = mapped_column(Date)
    created_by: Mapped[int] = mapped_column(
        ForeignKey("users.id", name="fk_business_costs_created_by"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_by: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", name="fk_business_costs_deleted_by")
    )
