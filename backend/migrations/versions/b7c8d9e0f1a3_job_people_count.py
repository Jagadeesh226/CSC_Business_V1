"""jobs: how many people, and the choice inside a type

Client change, 27 Dec 2026: a tenant verification is charged for each person,
and one for a company says what it is for.

- ``jobs.people_count``: how many people, for a type whose fee is for each
  person; empty on every other job.
- ``jobs.service_option``: the choice inside the type ("Commercial Use").

Jobs made before this keep both empty. The types of a service (JSON) need no
change: one without the new keys has a fee for the whole job and no choices.

Downgrade: both columns are dropped. The option stays in the job's service
name, and the number of people in the text of its first fee.

Revision ID: b7c8d9e0f1a3
Revises: e3f4a5b6c7d9
Create Date: 2026-12-27 11:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b7c8d9e0f1a3"
down_revision: Union[str, Sequence[str], None] = "e3f4a5b6c7d9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("jobs", sa.Column("service_option", sa.String(60), nullable=True))
    op.add_column("jobs", sa.Column("people_count", sa.Integer(), nullable=True))
    op.create_check_constraint(
        "ck_jobs_people_count",
        "jobs",
        "people_count IS NULL OR people_count BETWEEN 1 AND 500",
    )


def downgrade() -> None:
    op.drop_constraint("ck_jobs_people_count", "jobs", type_="check")
    op.drop_column("jobs", "people_count")
    op.drop_column("jobs", "service_option")
