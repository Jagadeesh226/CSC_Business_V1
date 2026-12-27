"""electricity bills looked up on the Goa electricity payment site

Client change, 27 Dec 2026: a photo of an electricity bill gives the contract
account number, the bill's details come from the payment site, and the people
concerned are told 10 and 5 days before the due date.

- ``electricity_bills``: one row per contract account and bill number.
- ``electricity_lookups``: each search, who made it and what it found.
- ``notifications.electricity_bill_id`` and the kind 'electricity_bill_due'.
- ``background_tasks``: the task 'electricity_lookup'.
- ``document_reads``: the kind 'electricity_bill'.

Downgrade: the bills and their notifications, tasks and waiting photo reads
are deleted.

Revision ID: c8d9e0f1a2b4
Revises: b7c8d9e0f1a3
Create Date: 2026-12-27 16:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "c8d9e0f1a2b4"
down_revision: str | Sequence[str] | None = "b7c8d9e0f1a3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TASKS = ("document_ocr", "report_export", "document_read_ocr", "customer_photo")
KINDS = (
    "vehicle_expiry",
    "job_assigned",
    "ocr_failed",
    "task_failed",
    "export_ready",
    "export_failed",
    "birthdays",
    "follow_up_due",
    "vehicle_reading_mismatch",
    "target_reached",
    "bonus_due",
    "bonus_given",
    "paid",
)
READ_TYPES = (
    "aadhaar",
    "pan",
    "auto",
    "driving_licence",
    "other",
    "vehicle",
    "rc",
    "insurance",
    "puc",
    "permit",
    "fitness",
    "tax_receipt",
    "vehicle_status_screenshot",
)


def _in(values) -> str:
    return ", ".join(f"'{v}'" for v in values)


def _replace_checks(tasks, kinds, reads) -> None:
    detected = [t for t in reads if t not in ("auto", "vehicle")]
    for table, name, rule in (
        (
            "background_tasks",
            "ck_background_tasks_type",
            f"task_type IN ({_in(tasks)})",
        ),
        ("notifications", "ck_notifications_kind", f"kind IN ({_in(kinds)})"),
        (
            "document_reads",
            "ck_document_reads_type",
            f"document_type IN ({_in(reads)})",
        ),
        (
            "document_reads",
            "ck_document_reads_detected_type",
            f"detected_type IS NULL OR detected_type IN ({_in(detected)})",
        ),
    ):
        op.drop_constraint(name, table, type_="check")
        op.create_check_constraint(name, table, rule)


def _when(name: str, nullable: bool = True, now: bool = False) -> sa.Column:
    return sa.Column(
        name,
        sa.DateTime(timezone=True),
        nullable=nullable,
        server_default=sa.func.now() if now else None,
    )


def upgrade() -> None:
    op.create_table(
        "electricity_bills",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("contract_account", sa.String(11), nullable=False),
        sa.Column("bill_key", sa.String(100), nullable=False),
        sa.Column("name", sa.String(200)),
        sa.Column("bill_no", sa.String(100)),
        sa.Column("bill_date", sa.Date()),
        sa.Column("due_date", sa.Date()),
        sa.Column("amount", sa.Numeric(12, 2)),
        sa.Column("details", postgresql.JSONB(), nullable=False),
        sa.Column(
            "created_by",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_electricity_bills_created_by"),
            nullable=False,
        ),
        _when("created_at", nullable=False, now=True),
        _when("checked_at", nullable=False, now=True),
        _when("paid_at"),
        sa.Column(
            "paid_by",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_electricity_bills_paid_by"),
        ),
        _when("removed_at"),
        sa.Column(
            "removed_by",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_electricity_bills_removed_by"),
        ),
        sa.CheckConstraint(
            "contract_account ~ '^[0-9]{11}$'", name="ck_electricity_bills_account"
        ),
    )
    op.create_index(
        "uq_electricity_bills_account_bill",
        "electricity_bills",
        ["contract_account", "bill_key"],
        unique=True,
        postgresql_where=sa.text("removed_at IS NULL"),
    )
    op.create_index(
        "ix_electricity_bills_to_pay",
        "electricity_bills",
        ["due_date"],
        postgresql_where=sa.text("paid_at IS NULL AND removed_at IS NULL"),
    )
    op.create_table(
        "electricity_lookups",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("contract_account", sa.String(11), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("failure_reason", sa.String(300)),
        sa.Column(
            "bill_id",
            sa.Integer(),
            sa.ForeignKey("electricity_bills.id", name="fk_electricity_lookups_bill"),
        ),
        sa.Column(
            "requested_by",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_electricity_lookups_requested_by"),
            nullable=False,
        ),
        _when("created_at", nullable=False, now=True),
        _when("finished_at"),
        sa.CheckConstraint(
            "status IN ('pending', 'done', 'failed')",
            name="ck_electricity_lookups_status",
        ),
        sa.CheckConstraint(
            "status <> 'done' OR bill_id IS NOT NULL",
            name="ck_electricity_lookups_bill",
        ),
    )
    op.create_index(
        "ix_electricity_lookups_bill",
        "electricity_lookups",
        ["bill_id", "requested_by"],
    )
    op.create_index(
        "ix_electricity_lookups_requester",
        "electricity_lookups",
        ["requested_by", "created_at"],
    )
    op.add_column("notifications", sa.Column("electricity_bill_id", sa.Integer()))
    op.create_foreign_key(
        "fk_notifications_electricity_bill",
        "notifications",
        "electricity_bills",
        ["electricity_bill_id"],
        ["id"],
    )
    op.create_index(
        "ix_notifications_electricity_bill_id",
        "notifications",
        ["electricity_bill_id"],
    )
    _replace_checks(
        (*TASKS, "electricity_lookup"),
        (*KINDS, "electricity_bill_due"),
        (*READ_TYPES, "electricity_bill"),
    )


def downgrade() -> None:
    # What the older rules do not know. A photo read's stored file is left
    # behind unread, as with any read deleted by hand; reads live for a day.
    op.execute("DELETE FROM notifications WHERE kind = 'electricity_bill_due'")
    op.execute("DELETE FROM document_reads WHERE document_type = 'electricity_bill'")
    op.execute("DELETE FROM background_tasks WHERE task_type = 'electricity_lookup'")
    _replace_checks(TASKS, KINDS, READ_TYPES)
    op.drop_index("ix_notifications_electricity_bill_id", table_name="notifications")
    op.drop_constraint(
        "fk_notifications_electricity_bill", "notifications", type_="foreignkey"
    )
    op.drop_column("notifications", "electricity_bill_id")
    op.drop_table("electricity_lookups")
    op.drop_table("electricity_bills")
