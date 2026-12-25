"""merge: challan payments, and targets with the leaderboard and bonus

Rounds 11 and 14 were built side by side, each with its own migrations on
top of the same revision. This joins the two lines again; it changes
nothing in the database.

Revision ID: f7a8b9c0d1e3
Revises: d5e6f7a8b9c1, e6f7a8b9c0d2
Create Date: 2026-12-25 12:30:00.000000

"""

from typing import Sequence, Union

# revision identifiers, used by Alembic.
revision: str = "f7a8b9c0d1e3"
down_revision: Union[str, Sequence[str], None] = ("d5e6f7a8b9c1", "e6f7a8b9c0d2")
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
