from datetime import date, datetime

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class Job(Base):
    __tablename__ = "jobs"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'completed', 'cancelled')",
            name="ck_jobs_status",
        ),
        CheckConstraint(
            "people_count IS NULL OR people_count BETWEEN 1 AND 500",
            name="ck_jobs_people_count",
        ),
        # The customer list's "regular customers first" order counts each
        # customer's recent jobs.
        Index("ix_jobs_customer_id_created_at", "customer_id", "created_at"),
        # "Most used first" in the catalogue counts each service's recent jobs.
        Index("ix_jobs_service_id_created_at", "service_id", "created_at"),
        # Follow-up reminders look only at pending jobs with a time set.
        Index(
            "ix_jobs_follow_up_pending",
            "follow_up_at",
            postgresql_where=text("status = 'pending' AND follow_up_at IS NOT NULL"),
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    job_number: Mapped[str] = mapped_column(
        String(50), unique=True, index=True, nullable=False
    )
    customer_id: Mapped[int] = mapped_column(
        ForeignKey("customers.id"), nullable=False, index=True
    )
    service_id: Mapped[int | None] = mapped_column(
        ForeignKey("services.id", name="fk_jobs_service_id_services"),
        nullable=True,
        index=True,
    )
    # The service name when the job was created: renaming a service later
    # does not change existing jobs (owner decision). For a service with types
    # it holds the chosen one too: "Police Form/Tenant Verification/Individual".
    service_name: Mapped[str | None] = mapped_column(String(200))
    service_type: Mapped[str | None] = mapped_column(String(60))
    # The choice inside the type, for a type that has some ("Commercial Use").
    service_option: Mapped[str | None] = mapped_column(String(60))
    # How many people, for a type whose fee is for each person.
    people_count: Mapped[int | None] = mapped_column(Integer)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(
        String(50), default="pending", nullable=False, index=True
    )
    due_date: Mapped[date | None] = mapped_column(Date)
    # The customer's vehicle this job is for (RTO, insurance services).
    vehicle_id: Mapped[int | None] = mapped_column(
        ForeignKey("vehicles.id", name="fk_jobs_vehicle_id"), index=True
    )
    # When to follow up on this pending job (set by job updates); cleared
    # when the job is completed or cancelled.
    follow_up_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
