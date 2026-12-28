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
    UniqueConstraint,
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
    """The targets from one month on, with the amounts per job that go with
    them (``PerformanceJobAmount``). A month without a row uses the latest
    earlier row (or the code's defaults), so changing the targets never
    changes a month that is over.

    ``bonus_amount`` and ``extra_per_job`` are the one fixed amount for
    reaching the month's target. Until 27 Dec 2026 that was the whole
    incentive; months from before then keep theirs."""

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


class PerformanceJobAmount(Base):
    """What a finished job of a department earns (owner, 27 Dec 2026). The
    rows of one month are the whole list: a department without a row earns
    nothing."""

    __tablename__ = "performance_job_amounts"
    __table_args__ = (
        UniqueConstraint(
            "month", "category_id", name="uq_performance_job_amounts_category"
        ),
        CheckConstraint("amount > 0", name="ck_performance_job_amounts_amount"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    month: Mapped[date] = mapped_column(
        ForeignKey(
            "performance_targets.month",
            name="fk_performance_job_amounts_month",
            ondelete="CASCADE",
        ),
        nullable=False,
    )
    category_id: Mapped[int] = mapped_column(
        ForeignKey("service_categories.id", name="fk_performance_job_amounts_category"),
        nullable=False,
        index=True,
    )
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)


class EmployeeSalary(Base):
    """What an employee earns a month, from a month on. A month without a
    row uses the latest earlier row, like the targets."""

    __tablename__ = "employee_salaries"
    __table_args__ = (
        UniqueConstraint("user_id", "month", name="uq_employee_salaries_month"),
        CheckConstraint(
            "EXTRACT(DAY FROM month) = 1", name="ck_employee_salaries_month"
        ),
        CheckConstraint("amount >= 0", name="ck_employee_salaries_amount"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", name="fk_employee_salaries_user"), nullable=False
    )
    # The first day of the month.
    month: Mapped[date] = mapped_column(Date, nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    set_by: Mapped[int] = mapped_column(
        ForeignKey("users.id", name="fk_employee_salaries_set_by"), nullable=False
    )
    set_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class EmployeePay(Base):
    """What an employee was paid for one month: salary, additional incentive
    (the ``bonus`` columns) and extra money. It is a record: the app moves no
    money.
    A mistake is undone with a reason and kept, never deleted; one pay per
    person and month can stand."""

    __tablename__ = "employee_pays"
    __table_args__ = (
        Index(
            "uq_employee_pays_standing",
            "user_id",
            "month",
            unique=True,
            postgresql_where=text("cancelled_at IS NULL"),
        ),
        CheckConstraint("EXTRACT(DAY FROM month) = 1", name="ck_employee_pays_month"),
        CheckConstraint(
            "salary >= 0 AND bonus >= 0 AND extra >= 0 AND total > 0 "
            "AND total = salary + bonus + extra",
            name="ck_employee_pays_amounts",
        ),
        CheckConstraint(
            "(cancelled_at IS NULL) = (cancelled_by IS NULL) AND "
            "(cancelled_at IS NULL) = (cancel_reason IS NULL)",
            name="ck_employee_pays_cancelled",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", name="fk_employee_pays_user"), nullable=False
    )
    # The first day of the month it is for.
    month: Mapped[date] = mapped_column(Date, nullable=False)
    # As they were when it was paid.
    completed_jobs: Mapped[int] = mapped_column(Integer, nullable=False)
    monthly_target: Mapped[int] = mapped_column(Integer, nullable=False)
    salary: Mapped[Decimal] = mapped_column(Numeric(16, 2), nullable=False)
    # What the finished jobs earned by the rule of the month; null when
    # nothing.
    calculated_bonus: Mapped[Decimal | None] = mapped_column(Numeric(16, 2))
    # The additional incentive paid: that amount, or what the admin made it.
    bonus: Mapped[Decimal] = mapped_column(Numeric(16, 2), nullable=False)
    # Added by the admin; 0 when nothing was.
    extra: Mapped[Decimal] = mapped_column(Numeric(16, 2), nullable=False)
    total: Mapped[Decimal] = mapped_column(Numeric(16, 2), nullable=False)
    compliment: Mapped[str | None] = mapped_column(String(500))
    improvement: Mapped[str | None] = mapped_column(String(500))
    paid_by: Mapped[int] = mapped_column(
        ForeignKey("users.id", name="fk_employee_pays_paid_by"), nullable=False
    )
    paid_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancelled_by: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", name="fk_employee_pays_cancelled_by")
    )
    cancel_reason: Mapped[str | None] = mapped_column(Text)
