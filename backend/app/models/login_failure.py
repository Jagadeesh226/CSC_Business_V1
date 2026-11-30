from datetime import datetime

from sqlalchemy import DateTime, Index, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class LoginFailure(Base):
    """One failed sign-in (Phase 6.7). Counted per email and per network
    address to lock out password guessing; kept for a day by the daily
    clean-up. Times come from the database clock."""

    __tablename__ = "login_failures"
    __table_args__ = (
        Index("ix_login_failures_email_key_created_at", "email_key", "created_at"),
        Index("ix_login_failures_client_ip_created_at", "client_ip", "created_at"),
        Index("ix_login_failures_created_at", "created_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # The email as typed, lower-cased and trimmed: unknown emails lock too,
    # so a lockout never reveals whether an account exists.
    email_key: Mapped[str] = mapped_column(String(320), nullable=False)
    client_ip: Mapped[str | None] = mapped_column(String(45))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
