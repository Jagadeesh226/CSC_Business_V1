"""document types: needs_verification setting (owner rule, 7 Dec 2026)

Some documents, such as a passport-size photo, are kept and shown but never
checked. A document type with needs_verification false counts as done once
a document is uploaded, so it no longer blocks "Mark as submitted".

Existing rows get true, so nothing changes until an admin turns it off.

Revision ID: e7d1c4a9b2f3
Revises: d4e5f6a7b8c0
Create Date: 2026-12-07 10:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = "e7d1c4a9b2f3"
down_revision: Union[str, Sequence[str], None] = "d4e5f6a7b8c0"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        "document_types",
        sa.Column(
            "needs_verification",
            sa.Boolean(),
            server_default=sa.true(),
            nullable=False,
        ),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column("document_types", "needs_verification")
