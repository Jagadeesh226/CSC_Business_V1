"""unique service names, ignoring letter case (owner decision)

Two services may not share a name ("PAN card: new application" and
"pan card: new application" count as the same). Inactive services keep
their name. The API trims surrounding spaces before saving, so the index
only needs to ignore case, as for service categories.

If duplicates already exist the upgrade stops with a readable list of them
so the owner can rename the services first; nothing is changed.

Revision ID: d4e5f6a7b8c0
Revises: c3d4e5f6a7b9
Create Date: 2026-12-05 10:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = "d4e5f6a7b8c0"
down_revision: Union[str, Sequence[str], None] = "c3d4e5f6a7b9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

INDEX_NAME = "uq_services_name_lower"


class DuplicateServiceNamesError(RuntimeError):
    """Existing services share a name; they must be renamed before upgrading."""


def find_duplicate_names(connection) -> list[tuple[str, list[tuple[int, str, str]]]]:
    """Groups of services whose names match ignoring case.

    Each group is (lower-case name, [(id, code, name), ...]), in name order.
    """
    rows = connection.execute(
        sa.text(
            "SELECT id, code, name, lower(name) AS key FROM services "
            "WHERE lower(name) IN ("
            "  SELECT lower(name) FROM services "
            "  GROUP BY lower(name) HAVING count(*) > 1"
            ") ORDER BY lower(name), id"
        )
    ).all()
    groups: dict[str, list[tuple[int, str, str]]] = {}
    for row in rows:
        groups.setdefault(row.key, []).append((row.id, row.code, row.name))
    return list(groups.items())


def duplicate_names_message(groups) -> str:
    lines = [
        (
            "Cannot make service names unique: these services share a name "
            "(letter case ignored). Rename all but one in each group, then run "
            "the upgrade again."
        )
    ]
    for _key, services in groups:
        listed = ", ".join(
            f"id {sid} code {code!r} name {name!r}" for sid, code, name in services
        )
        lines.append(f"  - {listed}")
    return "\n".join(lines)


def upgrade() -> None:
    """Upgrade schema."""
    groups = find_duplicate_names(op.get_bind())
    if groups:
        raise DuplicateServiceNamesError(duplicate_names_message(groups))
    op.create_index(INDEX_NAME, "services", [sa.text("lower(name)")], unique=True)


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(INDEX_NAME, table_name="services")
