"""vehicle insurance tab (owner decision of 19 Dec 2026)

The Vehicles tab gets a third panel, "Vehicle Insurance", next to "RTO
Vahan" and "RTO Sarthi": service_categories.tab may now also be
'vehicle_insurance'.

Downgrade: categories on that panel go back to 'departments' (the
category and its services stay), then the old list of tabs is restored.

Revision ID: d2e3f4a5b6c7
Revises: c9d0e1f2a3b4
Create Date: 2026-12-19 10:00:00.000000

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d2e3f4a5b6c7"
down_revision: Union[str, Sequence[str], None] = "c9d0e1f2a3b4"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD_TABS = ("departments", "rto_vahan", "rto_sarthi")
NEW_TABS = (*OLD_TABS, "vehicle_insurance")


def _in(values) -> str:
    return ", ".join(f"'{v}'" for v in values)


def _replace(tabs) -> None:
    op.drop_constraint("ck_service_categories_tab", "service_categories", type_="check")
    op.create_check_constraint(
        "ck_service_categories_tab",
        "service_categories",
        f"tab IN ({_in(tabs)})",
    )


def upgrade() -> None:
    _replace(NEW_TABS)


def downgrade() -> None:
    op.execute(
        "UPDATE service_categories SET tab = 'departments' "
        f"WHERE tab NOT IN ({_in(OLD_TABS)})"
    )
    _replace(OLD_TABS)
