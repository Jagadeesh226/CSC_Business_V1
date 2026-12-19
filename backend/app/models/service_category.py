from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Index,
    Integer,
    String,
    Text,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

# Which screen tab a category (department) appears on: the Departments tab,
# or one of the three panels of the Vehicles tab.
CATEGORY_TABS = ("departments", "rto_vahan", "rto_sarthi", "vehicle_insurance")


class ServiceCategory(Base):
    __tablename__ = "service_categories"
    __table_args__ = (
        CheckConstraint(
            "tab IN ('departments', 'rto_vahan', 'rto_sarthi', 'vehicle_insurance')",
            name="ck_service_categories_tab",
        ),
        # Names are unique regardless of letter case ("Transport"/"transport").
        Index("uq_service_categories_name_lower", text("lower(name)"), unique=True),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(150), unique=True, nullable=False)
    code: Mapped[str] = mapped_column(
        String(50), unique=True, index=True, nullable=False
    )
    description: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    tab: Mapped[str] = mapped_column(
        String(20),
        default="departments",
        server_default="departments",
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
