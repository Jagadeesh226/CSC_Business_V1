from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

JOB_UPDATE_OUTCOMES = ("follow_up", "end_service")


class JobUpdateEntry(Base):
    """A remark someone made on a job and its outcome (client Phase 4):
    ``follow_up`` keeps the job pending until ``follow_up_at``;
    ``end_service`` completed it. Rows are never changed or removed."""

    __tablename__ = "job_updates"
    __table_args__ = (
        CheckConstraint(
            "outcome IN ('follow_up', 'end_service')",
            name="ck_job_updates_outcome",
        ),
        CheckConstraint(
            "outcome = 'follow_up' OR follow_up_at IS NULL",
            name="ck_job_updates_follow_up_at",
        ),
        # A job's updates, newest first, and its latest remark.
        Index("ix_job_updates_job_id_id", "job_id", "id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    job_id: Mapped[int] = mapped_column(
        ForeignKey("jobs.id", name="fk_job_updates_job_id_jobs"), nullable=False
    )
    remark: Mapped[str] = mapped_column(Text, nullable=False)
    outcome: Mapped[str] = mapped_column(String(20), nullable=False)
    follow_up_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_by: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", name="fk_job_updates_created_by_users")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
