from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    LargeBinary,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class CatalogueImage(Base):
    """The logo of one service category or one service.

    Logos are small catalogue pictures, not customer documents, so the
    normalised bytes (a re-encoded thumbnail, at most 256 px) are kept in
    the database. Each upload replaces the row, so the new row's id is the
    owner's ``logo_version``: it changes on every upload and is never
    reused, which lets clients cache ``.../logo?v=<id>`` for a long time.
    """

    __tablename__ = "catalogue_images"
    __table_args__ = (
        CheckConstraint(
            "(category_id IS NULL) <> (service_id IS NULL)",
            name="ck_catalogue_images_one_owner",
        ),
        CheckConstraint(
            "octet_length(data) <= 2097152", name="ck_catalogue_images_size"
        ),
        UniqueConstraint("category_id", name="uq_catalogue_images_category_id"),
        UniqueConstraint("service_id", name="uq_catalogue_images_service_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    category_id: Mapped[int | None] = mapped_column(
        ForeignKey("service_categories.id", name="fk_catalogue_images_category")
    )
    service_id: Mapped[int | None] = mapped_column(
        ForeignKey("services.id", name="fk_catalogue_images_service")
    )
    content_type: Mapped[str] = mapped_column(String(50), nullable=False)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    width: Mapped[int] = mapped_column(Integer, nullable=False)
    height: Mapped[int] = mapped_column(Integer, nullable=False)
    uploaded_by: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", name="fk_catalogue_images_uploaded_by")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
