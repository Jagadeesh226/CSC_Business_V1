"""challan payment details: what the e-Challan site shows under Payment

Owner request (24 Dec 2026): a "Pay Challan" button beside the picture shows
what the site shows for that challan. Challans of earlier checks have
nothing here.

Revision ID: c4d5e6f7a8b9
Revises: b3c4d5e6f7a9
Create Date: 2026-12-24 10:00:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "c4d5e6f7a8b9"
down_revision: Union[str, Sequence[str], None] = "b3c4d5e6f7a9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "challan_check_items", sa.Column("payment_kind", sa.String(length=20))
    )
    op.add_column(
        "challan_check_items", sa.Column("payment_text", sa.String(length=500))
    )
    op.create_check_constraint(
        "ck_challan_check_items_payment_kind",
        "challan_check_items",
        "payment_kind IN ('status', 'verify', 'payable')",
    )


def downgrade() -> None:
    op.drop_constraint(
        "ck_challan_check_items_payment_kind", "challan_check_items", type_="check"
    )
    op.drop_column("challan_check_items", "payment_text")
    op.drop_column("challan_check_items", "payment_kind")
