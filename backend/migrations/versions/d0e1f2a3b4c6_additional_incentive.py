"""additional incentive: an amount per finished job for each department

Client change, 27 Dec 2026: instead of one fixed bonus for reaching the
month's target, every finished job earns the amount set for its department
(on days on target, or all of them once the month's target is reached). The
admin may change the amount worked out before paying it.

- ``performance_job_amounts``: department and amount, with the targets of a
  month.
- The fixed amount ends: this month and any planned one have none from now
  on. Months that are over keep theirs.
- ``employee_pays``: an incentive may be paid below the month's target, so
  the check that refused it goes.

Downgrade: the amounts per job are dropped, and the fixed amounts that ended
stay empty (an admin sets them again). An incentive paid below the target
becomes extra money, so no total changes.

Revision ID: d0e1f2a3b4c6
Revises: c8d9e0f1a2b4
Create Date: 2026-12-27 22:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d0e1f2a3b4c6"
down_revision: str | Sequence[str] | None = "c8d9e0f1a2b4"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The first day of this month on the centre's calendar.
THIS_MONTH = (
    "CAST(date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AS date)"
)


def upgrade() -> None:
    op.create_table(
        "performance_job_amounts",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "month",
            sa.Date(),
            sa.ForeignKey(
                "performance_targets.month",
                name="fk_performance_job_amounts_month",
                ondelete="CASCADE",
            ),
            nullable=False,
        ),
        sa.Column(
            "category_id",
            sa.Integer(),
            sa.ForeignKey(
                "service_categories.id", name="fk_performance_job_amounts_category"
            ),
            nullable=False,
        ),
        sa.Column("amount", sa.Numeric(12, 2), nullable=False),
        sa.UniqueConstraint(
            "month", "category_id", name="uq_performance_job_amounts_category"
        ),
        sa.CheckConstraint("amount > 0", name="ck_performance_job_amounts_amount"),
    )
    op.create_index(
        "ix_performance_job_amounts_category_id",
        "performance_job_amounts",
        ["category_id"],
    )
    op.drop_constraint("ck_employee_pays_bonus", "employee_pays", type_="check")

    # This month may still follow an earlier one: give it a row of its own,
    # so that the earlier month keeps its amount.
    op.execute(
        "INSERT INTO performance_targets "
        "(month, daily_target, monthly_target, updated_by, updated_at) "
        f"SELECT {THIS_MONTH}, daily_target, monthly_target, updated_by, updated_at "
        "FROM (SELECT * FROM performance_targets "
        f"WHERE month <= {THIS_MONTH} ORDER BY month DESC LIMIT 1) in_force "
        f"WHERE month < {THIS_MONTH} AND bonus_amount IS NOT NULL"
    )
    op.execute(
        "UPDATE performance_targets SET bonus_amount = NULL, extra_per_job = NULL "
        f"WHERE month >= {THIS_MONTH}"
    )


def downgrade() -> None:
    op.execute(
        "UPDATE employee_pays SET extra = extra + bonus, bonus = 0 "
        "WHERE bonus > 0 AND completed_jobs < monthly_target"
    )
    op.create_check_constraint(
        "ck_employee_pays_bonus",
        "employee_pays",
        "bonus = 0 OR completed_jobs >= monthly_target",
    )
    op.drop_table("performance_job_amounts")
