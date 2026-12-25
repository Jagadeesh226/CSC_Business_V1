"""merge: the challan and targets line, and types of a service

Round 15 was built on round 14 without round 11. This joins the two lines
again; it changes nothing in the database.

Revision ID: b9c0d1e2f3a5
Revises: f7a8b9c0d1e3, a8b9c0d1e2f4
Create Date: 2026-12-25 15:30:00.000000

"""

from typing import Sequence, Union

# revision identifiers, used by Alembic.
revision: str = "b9c0d1e2f3a5"
down_revision: Union[str, Sequence[str], None] = ("f7a8b9c0d1e3", "a8b9c0d1e2f4")
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
