"""merge: the trial's line, and customers' pictures

Round 16 was built on round 15 without round 11. This joins the two lines
again; it changes nothing in the database.

Revision ID: d2e3f4a5b6c8
Revises: b9c0d1e2f3a5, c0d1e2f3a4b6
Create Date: 2026-12-25 17:30:00.000000

"""

from typing import Sequence, Union

# revision identifiers, used by Alembic.
revision: str = "d2e3f4a5b6c8"
down_revision: Union[str, Sequence[str], None] = ("b9c0d1e2f3a5", "c0d1e2f3a4b6")
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
