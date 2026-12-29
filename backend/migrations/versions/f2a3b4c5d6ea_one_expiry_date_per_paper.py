"""one expiry date for each vehicle paper

Owner, 29 Dec 2026: the check of a policy and of a PUC certificate showed
two boxes for the same date ("Valid until" and "Insurance valid until"),
and one stayed empty. A document type with both keeps the one named after
its paper; the vehicle's reading takes the date from the paper either way.
Only the list of fields asked for changes: no document, reading or
confirmed value is touched.

Downgrade: nothing to undo (the types work with either list).

Revision ID: f2a3b4c5d6ea
Revises: e1f2a3b4c5e9
Create Date: 2026-12-29 20:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "f2a3b4c5d6ea"
down_revision: str | Sequence[str] | None = "e1f2a3b4c5e9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SAME_DATE = {
    "insurance": "insurance_valid_until",
    "puc": "pucc_valid_until",
    "fitness": "fitness_valid_until",
    "tax_receipt": "tax_valid_until",
}


def upgrade() -> None:
    for role, key in SAME_DATE.items():
        op.execute(
            sa.text(
                "UPDATE document_types SET ocr_fields = ("
                "  SELECT jsonb_agg(f.value ORDER BY f.ordinality)"
                "  FROM jsonb_array_elements(ocr_fields) WITH ORDINALITY f"
                "  WHERE f.value->>'key' <> 'valid_until'"
                ") "
                "WHERE vehicle_role = :role "
                "AND ocr_fields @> '[{\"key\": \"valid_until\"}]' "
                "AND ocr_fields @> jsonb_build_array("
                "  jsonb_build_object('key', CAST(:key AS text)))"
            ).bindparams(role=role, key=key)
        )


def downgrade() -> None:
    pass
