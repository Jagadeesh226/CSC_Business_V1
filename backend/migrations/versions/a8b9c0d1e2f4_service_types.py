"""service types: the kinds a service comes in, chosen on a new job

Client change, 25 Dec 2026: a tenant verification is for an individual, a
family, a group or a company, and the job's service is called by it:
"Police Form/Tenant Verification/Individual".

- ``services.types``: [{"name": ..., "note": ...}], none for every service
  until an admin or the catalogue loader sets them.
- ``jobs.service_type``: the chosen one. Existing jobs have none.
  ``jobs.service_name`` keeps the full name, as it always did.

Downgrade: both columns are dropped. Jobs keep their full service name.

Revision ID: a8b9c0d1e2f4
Revises: e6f7a8b9c0d2
Create Date: 2026-12-25 13:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a8b9c0d1e2f4"
down_revision: Union[str, Sequence[str], None] = "e6f7a8b9c0d2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "services",
        sa.Column(
            "types",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="[]",
            nullable=False,
        ),
    )
    op.add_column(
        "jobs", sa.Column("service_type", sa.String(length=60), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("jobs", "service_type")
    op.drop_column("services", "types")
