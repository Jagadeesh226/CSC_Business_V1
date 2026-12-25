"""customer photos: a profile picture for each customer

Client change, 25 Dec 2026. The picture is found on the customer's document
or chosen by staff, and stored encrypted.

- ``customer_photos``: at most one row per customer.
- ``documents.photo_checked_version``: the file version already looked at.
  Empty for existing documents, so the worker looks at them once as well.
- ``background_tasks``: the new task type ``customer_photo``.

Downgrade: all profile pictures and their tasks are deleted.

Revision ID: c0d1e2f3a4b6
Revises: a8b9c0d1e2f4
Create Date: 2026-12-25 16:30:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c0d1e2f3a4b6"
down_revision: Union[str, Sequence[str], None] = "a8b9c0d1e2f4"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD_TASK_TYPES = "'document_ocr', 'report_export', 'document_read_ocr'"
NEW_TASK_TYPES = f"{OLD_TASK_TYPES}, 'customer_photo'"


def _task_types(allowed: str) -> None:
    op.drop_constraint("ck_background_tasks_type", "background_tasks", type_="check")
    op.create_check_constraint(
        "ck_background_tasks_type", "background_tasks", f"task_type IN ({allowed})"
    )


def upgrade() -> None:
    op.create_table(
        "customer_photos",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "customer_id",
            sa.Integer(),
            sa.ForeignKey("customers.id", name="fk_customer_photos_customer"),
            nullable=False,
        ),
        sa.Column("source", sa.String(length=10), nullable=False),
        sa.Column(
            "document_id",
            sa.Integer(),
            sa.ForeignKey("documents.id", name="fk_customer_photos_document"),
            nullable=True,
        ),
        sa.Column("document_version", sa.Integer(), nullable=True),
        sa.Column("image_sealed", sa.LargeBinary(), nullable=True),
        sa.Column(
            "set_by",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_customer_photos_set_by"),
            nullable=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "source IN ('document', 'upload', 'removed')",
            name="ck_customer_photos_source",
        ),
        sa.CheckConstraint(
            "(source = 'removed') = (image_sealed IS NULL)",
            name="ck_customer_photos_image",
        ),
        sa.CheckConstraint(
            "(source = 'document') = (document_id IS NOT NULL)",
            name="ck_customer_photos_document",
        ),
        sa.UniqueConstraint("customer_id", name="uq_customer_photos_customer_id"),
    )
    op.create_index(
        "ix_customer_photos_document_id", "customer_photos", ["document_id"]
    )
    op.add_column(
        "documents", sa.Column("photo_checked_version", sa.Integer(), nullable=True)
    )
    _task_types(NEW_TASK_TYPES)


def downgrade() -> None:
    op.execute("DELETE FROM background_tasks WHERE task_type = 'customer_photo'")
    _task_types(OLD_TASK_TYPES)
    op.drop_column("documents", "photo_checked_version")
    op.drop_table("customer_photos")
