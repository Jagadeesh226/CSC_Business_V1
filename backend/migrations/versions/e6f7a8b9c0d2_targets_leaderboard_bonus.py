"""targets, leaderboard and bonus: job credits, targets and bonuses

Client change, 25 Dec 2026: every employee has a target of completed jobs
per day (20) and per month (500); a leaderboard ranks employees by completed
jobs; reaching the month's target earns a bonus that an admin gives.

- ``job_credits``: whose finished job it is and when it counts, one row per
  job. Jobs that are completed now are filled in from the status history:
  the person who last completed it if that is an employee, otherwise the
  first employee assigned to it, otherwise the admin who completed it.
- ``performance_targets``: the targets and bonus from a month on. No rows
  are made: the app's defaults are 20 a day, 500 a month and no amount.
- ``employee_bonuses``: bonuses given, kept when undone.
- notifications: kinds 'target_reached', 'bonus_due' and 'bonus_given'.

Downgrade: the three tables are dropped (who was given which bonus is
lost) and notifications of the new kinds are deleted.

Revision ID: e6f7a8b9c0d2
Revises: b3c4d5e6f7a9
Create Date: 2026-12-25 12:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e6f7a8b9c0d2"
down_revision: Union[str, Sequence[str], None] = "b3c4d5e6f7a9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD_KINDS = (
    "'vehicle_expiry', 'job_assigned', 'ocr_failed', "
    "'task_failed', 'export_ready', 'export_failed', 'birthdays', "
    "'follow_up_due', 'vehicle_reading_mismatch'"
)
ADDED_KINDS = "'target_reached', 'bonus_due', 'bonus_given'"

BACKFILL = """
    INSERT INTO job_credits (job_id, user_id, as_employee, counted_at)
    SELECT
        j.id,
        CASE WHEN closer.role = 'employee' THEN closer.id
             ELSE COALESCE(worker.user_id, closer.id) END,
        COALESCE(closer.role = 'employee', false) OR worker.user_id IS NOT NULL,
        done.changed_at
    FROM jobs j
    JOIN LATERAL (
        SELECT h.changed_at, h.changed_by
        FROM job_status_history h
        WHERE h.job_id = j.id AND h.new_status = 'completed'
        ORDER BY h.id DESC
        LIMIT 1
    ) done ON true
    LEFT JOIN users closer ON closer.id = done.changed_by
    LEFT JOIN LATERAL (
        SELECT a.user_id
        FROM job_assignments a
        JOIN users u ON u.id = a.user_id AND u.role = 'employee'
        WHERE a.job_id = j.id AND a.unassigned_at IS NULL
        ORDER BY a.assigned_at, a.id
        LIMIT 1
    ) worker ON true
    WHERE j.status = 'completed'
      AND (closer.id IS NOT NULL OR worker.user_id IS NOT NULL)
"""


def _notification_kinds(kinds: str) -> None:
    op.drop_constraint("ck_notifications_kind", "notifications", type_="check")
    op.create_check_constraint(
        "ck_notifications_kind", "notifications", f"kind IN ({kinds})"
    )


def upgrade() -> None:
    op.create_table(
        "job_credits",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "job_id",
            sa.Integer(),
            sa.ForeignKey("jobs.id", name="fk_job_credits_job"),
            nullable=False,
        ),
        sa.Column(
            "user_id",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_job_credits_user"),
            nullable=False,
        ),
        sa.Column("as_employee", sa.Boolean(), nullable=False),
        sa.Column(
            "counted_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("reopened_at", sa.DateTime(timezone=True)),
    )
    op.create_index("uq_job_credits_job", "job_credits", ["job_id"], unique=True)
    op.create_index(
        "ix_job_credits_counting",
        "job_credits",
        ["counted_at", "user_id"],
        postgresql_where=sa.text("reopened_at IS NULL"),
    )
    op.create_index("ix_job_credits_user", "job_credits", ["user_id", "counted_at"])
    op.execute(BACKFILL)

    op.create_table(
        "performance_targets",
        sa.Column("month", sa.Date(), primary_key=True),
        sa.Column("daily_target", sa.Integer(), nullable=False),
        sa.Column("monthly_target", sa.Integer(), nullable=False),
        sa.Column("bonus_amount", sa.Numeric(12, 2)),
        sa.Column("extra_per_job", sa.Numeric(12, 2)),
        sa.Column(
            "updated_by",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_performance_targets_updated_by"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "EXTRACT(DAY FROM month) = 1", name="ck_performance_targets_month"
        ),
        sa.CheckConstraint(
            "daily_target >= 1 AND monthly_target >= daily_target",
            name="ck_performance_targets_targets",
        ),
        sa.CheckConstraint(
            "(bonus_amount IS NULL OR bonus_amount > 0) AND "
            "(extra_per_job IS NULL OR "
            "(extra_per_job > 0 AND bonus_amount IS NOT NULL))",
            name="ck_performance_targets_bonus",
        ),
    )

    op.create_table(
        "employee_bonuses",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "user_id",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_employee_bonuses_user"),
            nullable=False,
        ),
        sa.Column("month", sa.Date(), nullable=False),
        sa.Column("completed_jobs", sa.Integer(), nullable=False),
        sa.Column("monthly_target", sa.Integer(), nullable=False),
        sa.Column("calculated_amount", sa.Numeric(12, 2)),
        sa.Column("amount", sa.Numeric(12, 2), nullable=False),
        sa.Column("note", sa.String(500)),
        sa.Column(
            "given_by",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_employee_bonuses_given_by"),
            nullable=False,
        ),
        sa.Column(
            "given_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("cancelled_at", sa.DateTime(timezone=True)),
        sa.Column(
            "cancelled_by",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_employee_bonuses_cancelled_by"),
        ),
        sa.Column("cancel_reason", sa.Text()),
        sa.CheckConstraint(
            "EXTRACT(DAY FROM month) = 1", name="ck_employee_bonuses_month"
        ),
        sa.CheckConstraint("amount > 0", name="ck_employee_bonuses_amount"),
        sa.CheckConstraint(
            "completed_jobs >= monthly_target", name="ck_employee_bonuses_reached"
        ),
        sa.CheckConstraint(
            "(cancelled_at IS NULL) = (cancelled_by IS NULL) AND "
            "(cancelled_at IS NULL) = (cancel_reason IS NULL)",
            name="ck_employee_bonuses_cancelled",
        ),
    )
    op.create_index(
        "uq_employee_bonuses_standing",
        "employee_bonuses",
        ["user_id", "month"],
        unique=True,
        postgresql_where=sa.text("cancelled_at IS NULL"),
    )

    _notification_kinds(f"{OLD_KINDS}, {ADDED_KINDS}")


def downgrade() -> None:
    op.execute(f"DELETE FROM notifications WHERE kind IN ({ADDED_KINDS})")
    _notification_kinds(OLD_KINDS)
    op.drop_table("employee_bonuses")
    op.drop_table("performance_targets")
    op.drop_table("job_credits")
