"""vehicle document roles (review of 14 Dec 2026, owner decision S-6)

Only catalogue types with an explicit vehicle role are vehicle documents:
document_types.vehicle_role gains 'insurance', 'puc', 'permit', 'fitness'
and 'tax_receipt' (set by the owner in the catalogue; nothing is matched
by code names, so no existing type gets a role here).

Downgrade: the new roles are cleared (the types stay, as ordinary types).

Revision ID: c9d0e1f2a3b4
Revises: b8c9d0e1f2a3
Create Date: 2026-12-14 18:00:00.000000

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c9d0e1f2a3b4"
down_revision: Union[str, Sequence[str], None] = "b8c9d0e1f2a3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD_ROLES = ("registration_certificate", "vehicle_status_screenshot")
NEW_ROLES = (*OLD_ROLES, "insurance", "puc", "permit", "fitness", "tax_receipt")


def _in(values) -> str:
    return ", ".join(f"'{v}'" for v in values)


def _replace(roles) -> None:
    op.drop_constraint("ck_document_types_vehicle_role", "document_types", type_="check")
    op.create_check_constraint(
        "ck_document_types_vehicle_role",
        "document_types",
        f"vehicle_role IS NULL OR vehicle_role IN ({_in(roles)})",
    )


def upgrade() -> None:
    _replace(NEW_ROLES)


def downgrade() -> None:
    op.execute(
        "UPDATE document_types SET vehicle_role = NULL "
        f"WHERE vehicle_role NOT IN ({_in(OLD_ROLES)})"
    )
    _replace(OLD_ROLES)
