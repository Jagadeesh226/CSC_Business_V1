from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    Numeric,
    String,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

# starting -> waiting_captcha -> checking -> done | no_records
#                 ^                 |
#                 +-- wrong CAPTCHA-+   (at most MAX_TRIES answers)
# Any open state can end as failed; waiting_captcha also as expired.
CHALLAN_CHECK_STATUSES = (
    "starting",
    "waiting_captcha",
    "checking",
    "done",
    "no_records",
    "failed",
    "expired",
)
# What the site offers under "Payment": a status message, a payment that was
# started and is not confirmed, or paying online there.
CHALLAN_PAYMENT_KINDS = ("status", "verify", "payable")
CHALLAN_PAYMENT_STATUSES = ("starting", "ready", "failed")
OPEN_CHALLAN_STATUSES = ("starting", "waiting_captcha", "checking")


def _in(values) -> str:
    return ", ".join(f"'{v}'" for v in values)


class ChallanCheck(Base):
    """One look-up of a vehicle's pending e-Challans on the government site.

    The browser page lives in one background worker (``runner_id``), which
    keeps its lease fresh while the page is open. A person answers the
    site's CAPTCHA (``captcha_png`` is the image shown; ``captcha_answer``
    is the answer waiting to be typed in by the worker). CAPTCHA images are
    cleared as soon as they are no longer needed; the summary (count,
    amount, date) is kept.
    """

    __tablename__ = "challan_checks"
    __table_args__ = (
        CheckConstraint(
            f"status IN ({_in(CHALLAN_CHECK_STATUSES)})",
            name="ck_challan_checks_status",
        ),
        CheckConstraint("tries >= 0", name="ck_challan_checks_tries"),
        Index(
            "ix_challan_checks_open",
            "status",
            postgresql_where=text(f"status IN ({_in(OPEN_CHALLAN_STATUSES)})"),
        ),
        Index("ix_challan_checks_vehicle_created", "vehicle_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    vehicle_id: Mapped[int] = mapped_column(
        ForeignKey("vehicles.id", name="fk_challan_checks_vehicle"), nullable=False
    )
    # The number typed on the site (upper case, letters and digits only).
    registration_key: Mapped[str] = mapped_column(String(20), nullable=False)
    requested_by: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", name="fk_challan_checks_requested_by")
    )
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    tries: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Shown to staff: our own wording, or the site's message when it failed.
    message: Mapped[str | None] = mapped_column(String(300))
    total_count: Mapped[int | None] = mapped_column(Integer)
    total_amount: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    captcha_png: Mapped[bytes | None] = mapped_column(LargeBinary)
    # Bumped on every new CAPTCHA picture, so screens know to reload it.
    captcha_version: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    captcha_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    captcha_answer: Mapped[str | None] = mapped_column(String(6))
    refresh_requested: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False
    )
    runner_id: Mapped[str | None] = mapped_column(String(100))
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class ChallanCheckItem(Base):
    """One pending challan found by a check. The site's (masked) violator
    name is never stored."""

    __tablename__ = "challan_check_items"
    __table_args__ = (
        UniqueConstraint("check_id", "position", name="uq_challan_check_items_pos"),
        CheckConstraint(
            f"payment_kind IN ({_in(CHALLAN_PAYMENT_KINDS)})",
            name="ck_challan_check_items_payment_kind",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    check_id: Mapped[int] = mapped_column(
        ForeignKey(
            "challan_checks.id",
            name="fk_challan_check_items_check",
            ondelete="CASCADE",
        ),
        nullable=False,
        index=True,
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    challan_no: Mapped[str] = mapped_column(String(60), nullable=False)
    challan_date: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    state: Mapped[str | None] = mapped_column(String(20))
    department: Mapped[str | None] = mapped_column(String(200))
    office: Mapped[str | None] = mapped_column(String(200))
    amount: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    status: Mapped[str | None] = mapped_column(String(60))
    picture_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Null: not read (an earlier check, or the site did not show it).
    payment_kind: Mapped[str | None] = mapped_column(String(20))
    payment_text: Mapped[str | None] = mapped_column(String(500))


class ChallanPayment(Base):
    """A person asked to be taken to the page where they pay one challan.

    At most one per listed challan, so nothing is started twice. ``ready``
    means the Goa payment page has it (``echallan_no``); whether it was paid
    is not known here: checking the challans again shows that."""

    __tablename__ = "challan_payments"
    __table_args__ = (
        UniqueConstraint("item_id", name="uq_challan_payments_item"),
        CheckConstraint(
            f"status IN ({_in(CHALLAN_PAYMENT_STATUSES)})",
            name="ck_challan_payments_status",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    item_id: Mapped[int] = mapped_column(
        ForeignKey(
            "challan_check_items.id",
            name="fk_challan_payments_item",
            ondelete="CASCADE",
        ),
        nullable=False,
    )
    requested_by: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", name="fk_challan_payments_requested_by")
    )
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    message: Mapped[str | None] = mapped_column(String(400))
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    echallan_no: Mapped[str | None] = mapped_column(String(20))
    payment_url: Mapped[str | None] = mapped_column(String(1000))
    # Set just before the worker touches the site for it: from then on the
    # site may have recorded a payment as started. Null: certainly not.
    taken_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class ChallanPicture(Base):
    """A picture behind a challan's eye button. Private: served only
    through the API after the vehicle's access check, and removed after
    7 days by the daily clean-up."""

    __tablename__ = "challan_pictures"
    __table_args__ = (
        UniqueConstraint("item_id", "position", name="uq_challan_pictures_pos"),
        CheckConstraint(
            "octet_length(data) <= 5242880", name="ck_challan_pictures_size"
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    item_id: Mapped[int] = mapped_column(
        ForeignKey(
            "challan_check_items.id",
            name="fk_challan_pictures_item",
            ondelete="CASCADE",
        ),
        nullable=False,
        index=True,
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    content_type: Mapped[str] = mapped_column(String(50), nullable=False)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )
