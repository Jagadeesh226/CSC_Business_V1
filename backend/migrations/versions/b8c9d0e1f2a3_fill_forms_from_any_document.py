"""fill forms from any document (client request, 14 Dec 2026)

- document_reads: any document for the customer form ('auto' recognises
  it), vehicle documents for the add-vehicle form ('vehicle'); the kind
  recognised (detected_type) and the vehicle created with the read
  (vehicle_id).
- An active "Other document" type (OTHER_DOCUMENT, no OCR fields, no
  checking) for documents that match no catalogue type. Seeded with
  ON CONFLICT DO NOTHING: an existing type with that code is kept as it is.
- vehicle_intakes.kind: insurance, PUC, permit, fitness and tax receipt
  documents propose their validity dates for the vehicle with their
  number, like the vehicle status screenshot.

Downgrade: reads of the new types are deleted (an unused read's file stays
in storage until removed by hand), and so are readings of the new kinds;
the OTHER_DOCUMENT type is deleted if nothing uses it.

Revision ID: b8c9d0e1f2a3
Revises: a6b7c8d9e0f1
Create Date: 2026-12-14 12:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b8c9d0e1f2a3"
down_revision: Union[str, Sequence[str], None] = "a6b7c8d9e0f1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD_TYPES = ("aadhaar", "pan")
NEW_TYPES = (
    *OLD_TYPES,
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
DETECTED = tuple(t for t in NEW_TYPES if t not in ("auto", "vehicle"))
OLD_KINDS = ("registration_certificate", "vehicle_status_screenshot")
NEW_KINDS = (*OLD_KINDS, "insurance", "puc", "permit", "fitness", "tax_receipt")
OTHER_CODE = "OTHER_DOCUMENT"
OTHER_DESCRIPTION = (
    "Any document that matches no other type (for example a letter, a "
    "passbook or a bill read to fill the new-customer form). Kept with the "
    "customer; not checked."
)


def _in(values) -> str:
    return ", ".join(f"'{v}'" for v in values)


def _replace_check(table: str, name: str, condition: str) -> None:
    op.drop_constraint(name, table, type_="check")
    op.create_check_constraint(name, table, condition)


def upgrade() -> None:
    op.alter_column(
        "document_reads",
        "document_type",
        type_=sa.String(length=40),
        existing_type=sa.String(length=20),
        existing_nullable=False,
    )
    _replace_check(
        "document_reads", "ck_document_reads_type", f"document_type IN ({_in(NEW_TYPES)})"
    )
    op.add_column(
        "document_reads", sa.Column("detected_type", sa.String(length=40), nullable=True)
    )
    op.create_check_constraint(
        "ck_document_reads_detected_type",
        "document_reads",
        f"detected_type IS NULL OR detected_type IN ({_in(DETECTED)})",
    )
    op.add_column("document_reads", sa.Column("vehicle_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        "fk_document_reads_vehicle",
        "document_reads",
        "vehicles",
        ["vehicle_id"],
        ["id"],
        ondelete="SET NULL",
    )
    _replace_check("vehicle_intakes", "ck_vehicle_intakes_kind", f"kind IN ({_in(NEW_KINDS)})")
    op.get_bind().execute(
        sa.text(
            "INSERT INTO document_types (code, name, description, sensitivity, "
            "ocr_fields, vehicle_role, needs_verification, is_active, sort_order) "
            "SELECT :code, 'Other document', :description, 'normal', "
            "CAST('[]' AS JSONB), NULL, false, true, "
            "COALESCE(MAX(sort_order), 0) + 1 FROM document_types "
            "ON CONFLICT (code) DO NOTHING"
        ),
        {"code": OTHER_CODE, "description": OTHER_DESCRIPTION},
    )


def downgrade() -> None:
    op.execute(f"DELETE FROM vehicle_intakes WHERE kind NOT IN ({_in(OLD_KINDS)})")
    _replace_check("vehicle_intakes", "ck_vehicle_intakes_kind", f"kind IN ({_in(OLD_KINDS)})")
    op.execute(f"DELETE FROM document_reads WHERE document_type NOT IN ({_in(OLD_TYPES)})")
    op.drop_constraint("fk_document_reads_vehicle", "document_reads", type_="foreignkey")
    op.drop_column("document_reads", "vehicle_id")
    op.drop_constraint("ck_document_reads_detected_type", "document_reads", type_="check")
    op.drop_column("document_reads", "detected_type")
    _replace_check(
        "document_reads", "ck_document_reads_type", f"document_type IN ({_in(OLD_TYPES)})"
    )
    op.alter_column(
        "document_reads",
        "document_type",
        type_=sa.String(length=20),
        existing_type=sa.String(length=40),
        existing_nullable=False,
    )
    op.execute(
        f"DELETE FROM document_types t WHERE t.code = '{OTHER_CODE}' "
        "AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.document_type_id = t.id) "
        "AND NOT EXISTS (SELECT 1 FROM document_reads r "
        "WHERE r.document_type_id = t.id) "
        "AND NOT EXISTS (SELECT 1 FROM service_document_requirements r "
        "WHERE r.document_type_id = t.id) "
        "AND NOT EXISTS (SELECT 1 FROM job_checklist_items i "
        "WHERE i.document_type_id = t.id)"
    )
