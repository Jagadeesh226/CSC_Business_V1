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

PHOTO_SOURCES = ("document", "upload", "removed")


class CustomerPhoto(Base):
    """A customer's profile picture (client change, 25 Dec 2026).

    A small square JPEG, encrypted like the documents it can come from.
    ``source``: found on one of the customer's documents, chosen by staff,
    or ``removed`` by staff (no picture; none is taken from a document
    again). Each change replaces the row, so its id is the customer's
    ``photo_version``: never reused.
    """

    __tablename__ = "customer_photos"
    __table_args__ = (
        CheckConstraint(
            "source IN ('document', 'upload', 'removed')",
            name="ck_customer_photos_source",
        ),
        CheckConstraint(
            "(source = 'removed') = (image_sealed IS NULL)",
            name="ck_customer_photos_image",
        ),
        CheckConstraint(
            "(source = 'document') = (document_id IS NOT NULL)",
            name="ck_customer_photos_document",
        ),
        UniqueConstraint("customer_id", name="uq_customer_photos_customer_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    customer_id: Mapped[int] = mapped_column(
        ForeignKey("customers.id", name="fk_customer_photos_customer"), nullable=False
    )
    source: Mapped[str] = mapped_column(String(10), nullable=False)
    document_id: Mapped[int | None] = mapped_column(
        ForeignKey("documents.id", name="fk_customer_photos_document"), index=True
    )
    document_version: Mapped[int | None] = mapped_column(Integer)
    image_sealed: Mapped[bytes | None] = mapped_column(LargeBinary)
    # Nobody when it was found on a document.
    set_by: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", name="fk_customer_photos_set_by")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
