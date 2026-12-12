"""customers phase 2: date of birth, gender, document reads, settings

- customers.date_of_birth / customers.gender (optional).
- jobs(customer_id, created_at) index: the customer list's "regular
  customers first" order counts each customer's recent jobs.
- document_reads: an Aadhaar or PAN uploaded before the customer exists,
  read by OCR to fill the new-customer form; used once, or deleted with its
  file after 24 hours.
- app_settings: small admin-editable values (the birthday greeting).
- new background task type 'document_read_ocr'; new notification kind
  'birthdays'.

Revision ID: c7d8e9f0a1b2
Revises: b5e8d2f1c6a9
Create Date: 2026-12-12 10:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "c7d8e9f0a1b2"
down_revision: Union[str, Sequence[str], None] = "b5e8d2f1c6a9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD_TASK_TYPES = (
    "'document_ocr', 'vehicle_expiry_lookup', 'vehicle_mobile_lookup', "
    "'report_export'"
)
NEW_TASK_TYPES = OLD_TASK_TYPES + ", 'document_read_ocr'"
OLD_KINDS = (
    "'vehicle_expiry', 'job_assigned', 'ocr_failed', 'lookup_captcha', "
    "'task_failed', 'export_ready', 'export_failed'"
)
NEW_KINDS = OLD_KINDS + ", 'birthdays'"


def upgrade() -> None:
    op.add_column("customers", sa.Column("date_of_birth", sa.Date(), nullable=True))
    op.add_column("customers", sa.Column("gender", sa.String(length=10), nullable=True))
    op.create_check_constraint(
        "ck_customers_gender",
        "customers",
        "gender IS NULL OR gender IN ('male', 'female', 'other')",
    )
    op.create_check_constraint(
        "ck_customers_date_of_birth",
        "customers",
        "date_of_birth IS NULL OR date_of_birth >= DATE '1900-01-01'",
    )
    op.create_index(
        "ix_jobs_customer_id_created_at", "jobs", ["customer_id", "created_at"]
    )

    op.create_table(
        "app_settings",
        sa.Column("key", sa.String(length=100), primary_key=True),
        sa.Column("value", sa.Text(), nullable=False),
        sa.Column(
            "updated_by",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_app_settings_updated_by"),
            nullable=True,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
    )

    op.drop_constraint("ck_background_tasks_type", "background_tasks", type_="check")
    op.create_check_constraint(
        "ck_background_tasks_type", "background_tasks", f"task_type IN ({NEW_TASK_TYPES})"
    )
    op.drop_constraint("ck_notifications_kind", "notifications", type_="check")
    op.create_check_constraint(
        "ck_notifications_kind", "notifications", f"kind IN ({NEW_KINDS})"
    )

    op.create_table(
        "document_reads",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("document_type", sa.String(length=20), nullable=False),
        sa.Column(
            "document_type_id",
            sa.Integer(),
            sa.ForeignKey("document_types.id", name="fk_document_reads_document_type"),
            nullable=False,
        ),
        sa.Column(
            "uploaded_by",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_document_reads_uploaded_by"),
            nullable=False,
        ),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("filename", sa.String(length=255), nullable=False),
        sa.Column("storage_key", sa.String(length=500), nullable=False),
        sa.Column("content_type", sa.String(length=100), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("page_count", sa.Integer(), nullable=True),
        sa.Column(
            "task_id",
            sa.Integer(),
            sa.ForeignKey(
                "background_tasks.id",
                name="fk_document_reads_task",
                ondelete="SET NULL",
            ),
            nullable=True,
        ),
        sa.Column("provider", sa.String(length=100), nullable=True),
        sa.Column("provider_version", sa.String(length=100), nullable=True),
        sa.Column(
            "field_specs", postgresql.JSONB(astext_type=sa.Text()), nullable=False
        ),
        sa.Column(
            "confidences", postgresql.JSONB(astext_type=sa.Text()), nullable=False
        ),
        sa.Column("extraction_sealed", sa.LargeBinary(), nullable=True),
        sa.Column("failure_reason", sa.String(length=500), nullable=True),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "customer_id",
            sa.Integer(),
            sa.ForeignKey(
                "customers.id", name="fk_document_reads_customer", ondelete="SET NULL"
            ),
            nullable=True,
        ),
        sa.Column(
            "document_id",
            sa.Integer(),
            sa.ForeignKey(
                "documents.id", name="fk_document_reads_document", ondelete="SET NULL"
            ),
            nullable=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "document_type IN ('aadhaar', 'pan')", name="ck_document_reads_type"
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'done', 'failed')", name="ck_document_reads_status"
        ),
    )
    op.create_index("ix_document_reads_created_at", "document_reads", ["created_at"])
    op.create_index("ix_document_reads_uploaded_by", "document_reads", ["uploaded_by"])
    op.create_index("ix_document_reads_task_id", "document_reads", ["task_id"])


def downgrade() -> None:
    """Notifications and tasks of the new kinds are removed.

    Limitation: the encrypted files of reads not yet used (at most a day's
    worth, Aadhaar/PAN images) are NOT deleted from document storage: a
    migration has no safe access to storage, and deleting files before the
    transaction commits could lose them if the downgrade rolls back. Nothing
    finds them afterwards; let unused reads expire (24 hours, with a worker
    running) before downgrading, or remove them by hand.
    """
    # Results attached from a read may name the read's task (before review
    # S-1 the task id was copied); clear them before the tasks go.
    op.execute(
        "UPDATE ocr_results SET task_id = NULL WHERE task_id IN "
        "(SELECT id FROM background_tasks WHERE task_type = 'document_read_ocr')"
    )
    op.drop_index("ix_document_reads_task_id", table_name="document_reads")
    op.drop_index("ix_document_reads_uploaded_by", table_name="document_reads")
    op.drop_index("ix_document_reads_created_at", table_name="document_reads")
    op.drop_table("document_reads")

    op.execute("DELETE FROM notifications WHERE kind = 'birthdays'")
    op.drop_constraint("ck_notifications_kind", "notifications", type_="check")
    op.create_check_constraint(
        "ck_notifications_kind", "notifications", f"kind IN ({OLD_KINDS})"
    )
    op.execute("DELETE FROM background_tasks WHERE task_type = 'document_read_ocr'")
    op.drop_constraint("ck_background_tasks_type", "background_tasks", type_="check")
    op.create_check_constraint(
        "ck_background_tasks_type", "background_tasks", f"task_type IN ({OLD_TASK_TYPES})"
    )

    op.drop_table("app_settings")
    op.drop_index("ix_jobs_customer_id_created_at", table_name="jobs")
    op.drop_constraint("ck_customers_date_of_birth", "customers", type_="check")
    op.drop_constraint("ck_customers_gender", "customers", type_="check")
    op.drop_column("customers", "gender")
    op.drop_column("customers", "date_of_birth")
