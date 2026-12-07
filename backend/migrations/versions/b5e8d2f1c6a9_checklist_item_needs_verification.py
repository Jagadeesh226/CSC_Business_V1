"""job checklist items: frozen needs_verification (owner decision, 7 Dec 2026)

The document-type "Needs checking" setting applies to new jobs only. Each
checklist item keeps the value its type had when the job was created, like
the name, sensitivity and OCR fields already copied onto it.

Existing items are filled from the CURRENT document-type value, so every job
behaves exactly as it did just before this upgrade. New items get true by
default; job creation copies the type's value explicitly.

Revision ID: b5e8d2f1c6a9
Revises: e7d1c4a9b2f3
Create Date: 2026-12-07 18:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = "b5e8d2f1c6a9"
down_revision: Union[str, Sequence[str], None] = "e7d1c4a9b2f3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        "job_checklist_items",
        sa.Column("needs_verification", sa.Boolean(), nullable=True),
    )
    op.execute(
        "UPDATE job_checklist_items AS i SET needs_verification = t.needs_verification "
        "FROM document_types AS t WHERE t.id = i.document_type_id"
    )
    # document_type_id is NOT NULL with a foreign key, so every row was
    # filled; this only guards against the impossible.
    op.execute(
        "UPDATE job_checklist_items SET needs_verification = true "
        "WHERE needs_verification IS NULL"
    )
    op.alter_column(
        "job_checklist_items",
        "needs_verification",
        nullable=False,
        server_default=sa.true(),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column("job_checklist_items", "needs_verification")
