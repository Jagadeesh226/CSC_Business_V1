from datetime import date, datetime
from decimal import Decimal
from typing import Any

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
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

LOOKUP_STATUSES = ("pending", "done", "failed")


class ElectricityBill(Base):
    """One electricity bill as the Goa electricity payment site showed it.

    One row per contract account and bill number: next month's bill of the
    same account is another row, and looking the same bill up again brings
    its row up to date. ``details`` holds every value of the site as text;
    the columns beside it are what is searched, sorted and reminded of.

    ``paid_at`` is set by a person (the app pays nothing). ``removed_at``
    takes a bill off the list (a wrong number typed); the row stays.
    """

    __tablename__ = "electricity_bills"
    __table_args__ = (
        CheckConstraint(
            "contract_account ~ '^[0-9]{11}$'", name="ck_electricity_bills_account"
        ),
        Index(
            "uq_electricity_bills_account_bill",
            "contract_account",
            "bill_key",
            unique=True,
            postgresql_where=text("removed_at IS NULL"),
        ),
        # The daily check looks for bills still to be paid by due date.
        Index(
            "ix_electricity_bills_to_pay",
            "due_date",
            postgresql_where=text("paid_at IS NULL AND removed_at IS NULL"),
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    contract_account: Mapped[str] = mapped_column(String(11), nullable=False)
    # The bill number; the bill's period when the site gives no number.
    bill_key: Mapped[str] = mapped_column(String(100), nullable=False)
    name: Mapped[str | None] = mapped_column(String(200))
    bill_no: Mapped[str | None] = mapped_column(String(100))
    bill_date: Mapped[date | None] = mapped_column(Date)
    due_date: Mapped[date | None] = mapped_column(Date)
    amount: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    # {field key: the site's text}, keys from integration.electricity.FIELDS.
    details: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    created_by: Mapped[int] = mapped_column(
        ForeignKey("users.id", name="fk_electricity_bills_created_by"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    # When the site last gave these details.
    checked_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    paid_by: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", name="fk_electricity_bills_paid_by")
    )
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    removed_by: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", name="fk_electricity_bills_removed_by")
    )


class ElectricityLookup(Base):
    """One search on the electricity site for a contract account.

    The worker does it. A finished one names the bill it found, and that is
    also who may see the bill and is reminded of it: the people who looked
    it up (and the admins). One that found nothing is deleted after a while.
    """

    __tablename__ = "electricity_lookups"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'done', 'failed')",
            name="ck_electricity_lookups_status",
        ),
        CheckConstraint(
            "status <> 'done' OR bill_id IS NOT NULL",
            name="ck_electricity_lookups_bill",
        ),
        Index("ix_electricity_lookups_bill", "bill_id", "requested_by"),
        Index("ix_electricity_lookups_requester", "requested_by", "created_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    contract_account: Mapped[str] = mapped_column(String(11), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    # A fixed, safe sentence shown to the person who searched.
    failure_reason: Mapped[str | None] = mapped_column(String(300))
    bill_id: Mapped[int | None] = mapped_column(
        ForeignKey("electricity_bills.id", name="fk_electricity_lookups_bill")
    )
    requested_by: Mapped[int] = mapped_column(
        ForeignKey("users.id", name="fk_electricity_lookups_requested_by"),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
