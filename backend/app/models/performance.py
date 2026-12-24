from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class JobCredit(Base):
    """Whose finished job it is, and when it counts (client change, 25 Dec
    2026): the one source of every "completed jobs" number of a person.

    One row per job, so a job can never count twice. ``reopened_at`` is set
    while the job is open again: it does not count then. The rules are in
    ``app.services.credit_service``."""

    __tablename__ = "job_credits"
    __table_args__ = (
        Index("uq_job_credits_job", "job_id", unique=True),
        # The leaderboard reads a whole period, a person's page their part.
        Index(
            "ix_job_credits_counting",
            "counted_at",
            "user_id",
            postgresql_where=text("reopened_at IS NULL"),
        ),
        Index("ix_job_credits_user", "user_id", "counted_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    job_id: Mapped[int] = mapped_column(
        ForeignKey("jobs.id", name="fk_job_credits_job"), nullable=False
    )
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", name="fk_job_credits_user"), nullable=False
    )
    # False: finished by an admin with no employee on the job. It counts for
    # the centre, not on the leaderboard or for a bonus.
    as_employee: Mapped[bool] = mapped_column(nullable=False)
    counted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    reopened_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PerformanceTarget(Base):
    """The targets and the bonus from one month on. A month without a row
    uses the latest earlier row (or the code's defaults), so changing the
    targets never changes a month that is over."""

    __tablename__ = "performance_targets"
    __table_args__ = (
        CheckConstraint(
            "EXTRACT(DAY FROM month) = 1", name="ck_performance_targets_month"
        ),
        CheckConstraint(
            "daily_target >= 1 AND monthly_target >= daily_target",
            name="ck_performance_targets_targets",
        ),
        CheckConstraint(
            "(bonus_amount IS NULL OR bonus_amount > 0) AND "
            "(extra_per_job IS NULL OR "
            "(extra_per_job > 0 AND bonus_amount IS NOT NULL))",
            name="ck_performance_targets_bonus",
        ),
    )

    # The first day of the month.
    month: Mapped[date] = mapped_column(Date, primary_key=True)
    daily_target: Mapped[int] = mapped_column(Integer, nullable=False)
    monthly_target: Mapped[int] = mapped_column(Integer, nullable=False)
    # Null until an admin decides the amount.
    bonus_amount: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    # Added for every job above the monthly target; null when not used.
    extra_per_job: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    updated_by: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", name="fk_performance_targets_updated_by")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class EmployeeBonus(Base):
    """A bonus an admin gave an employee for one month. It is a record: the
    app moves no money. A mistake is undone with a reason and kept, never
    deleted; one bonus per person and month can stand."""

    __tablename__ = "employee_bonuses"
    __table_args__ = (
        Index(
            "uq_employee_bonuses_standing",
            "user_id",
            "month",
            unique=True,
            postgresql_where=text("cancelled_at IS NULL"),
        ),
        CheckConstraint(
            "EXTRACT(DAY FROM month) = 1", name="ck_employee_bonuses_month"
        ),
        CheckConstraint("amount > 0", name="ck_employee_bonuses_amount"),
        # Only completed jobs earn it.
        CheckConstraint(
            "completed_jobs >= monthly_target", name="ck_employee_bonuses_reached"
        ),
        CheckConstraint(
            "(cancelled_at IS NULL) = (cancelled_by IS NULL) AND "
            "(cancelled_at IS NULL) = (cancel_reason IS NULL)",
            name="ck_employee_bonuses_cancelled",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", name="fk_employee_bonuses_user"), nullable=False
    )
    # The first day of the month it is for.
    month: Mapped[date] = mapped_column(Date, nullable=False)
    # As they were when it was given.
    completed_jobs: Mapped[int] = mapped_column(Integer, nullable=False)
    monthly_target: Mapped[int] = mapped_column(Integer, nullable=False)
    # What the rule worked out; null when no amount was set.
    calculated_amount: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    note: Mapped[str | None] = mapped_column(String(500))
    given_by: Mapped[int] = mapped_column(
        ForeignKey("users.id", name="fk_employee_bonuses_given_by"), nullable=False
    )
    given_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancelled_by: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", name="fk_employee_bonuses_cancelled_by")
    )
    cancel_reason: Mapped[str | None] = mapped_column(Text)
