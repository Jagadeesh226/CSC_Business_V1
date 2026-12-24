"""challan payments: going on to the page where a person pays a challan

Owner request (24 Dec 2026): after "Pay Challan" the system goes through the
site's payment steps up to the Goa payment page, where the employee pays.

Revision ID: d5e6f7a8b9c1
Revises: c4d5e6f7a8b9
Create Date: 2026-12-24 14:00:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "d5e6f7a8b9c1"
down_revision: Union[str, Sequence[str], None] = "c4d5e6f7a8b9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "challan_payments",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("item_id", sa.Integer(), nullable=False),
        sa.Column("requested_by", sa.Integer()),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("message", sa.String(length=400)),
        sa.Column("amount", sa.Numeric(12, 2), nullable=False),
        sa.Column("echallan_no", sa.String(length=20)),
        sa.Column("payment_url", sa.String(length=1000)),
        sa.Column("taken_at", sa.DateTime(timezone=True)),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["item_id"],
            ["challan_check_items.id"],
            name="fk_challan_payments_item",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["requested_by"], ["users.id"], name="fk_challan_payments_requested_by"
        ),
        sa.UniqueConstraint("item_id", name="uq_challan_payments_item"),
        sa.CheckConstraint(
            "status IN ('starting', 'ready', 'failed')",
            name="ck_challan_payments_status",
        ),
    )


def downgrade() -> None:
    op.drop_table("challan_payments")
