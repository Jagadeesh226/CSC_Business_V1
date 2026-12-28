"""other costs of the centre, for the profit report

Client change, 28 Dec 2026: an admin adds what running the centre costs
besides salaries (electricity, internet, rent), once or for every month.

Downgrade: the costs are dropped.

Revision ID: e1f2a3b4c5e9
Revises: d0e1f2a3b4c6
Create Date: 2026-12-28 13:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e1f2a3b4c5e9"
down_revision: str | Sequence[str] | None = "d0e1f2a3b4c6"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "business_costs",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("amount", sa.Numeric(12, 2), nullable=False),
        sa.Column("day", sa.Date()),
        sa.Column("from_month", sa.Date()),
        sa.Column("until_month", sa.Date()),
        sa.Column(
            "created_by",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_business_costs_created_by"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("deleted_at", sa.DateTime(timezone=True)),
        sa.Column(
            "deleted_by",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_business_costs_deleted_by"),
        ),
        sa.CheckConstraint("amount > 0", name="ck_business_costs_amount"),
        sa.CheckConstraint(
            "(day IS NULL) <> (from_month IS NULL)", name="ck_business_costs_when"
        ),
        sa.CheckConstraint(
            "EXTRACT(DAY FROM from_month) = 1 AND EXTRACT(DAY FROM until_month) = 1",
            name="ck_business_costs_months",
        ),
        sa.CheckConstraint(
            "until_month IS NULL OR until_month >= from_month",
            name="ck_business_costs_until",
        ),
    )
    op.create_index(
        "ix_business_costs_standing",
        "business_costs",
        ["day", "from_month"],
        postgresql_where=sa.text("deleted_at IS NULL"),
    )


def downgrade() -> None:
    op.drop_table("business_costs")
