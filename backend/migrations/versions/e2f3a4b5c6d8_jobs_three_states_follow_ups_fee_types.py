"""client Phase 4: three job states, remarks and follow-ups, two fee types

Owner decisions of 12 Dec 2026:

- Jobs have three states only: pending, completed, cancelled. Jobs that
  were in_progress, waiting_for_documents or submitted become pending; each
  such job gets one status-history row (old status -> pending, no user,
  reason below), so its history still ends in its current status. Earlier
  history rows are a record and are not rewritten.
- job_updates: a remark on a job and its outcome (follow_up or
  end_service); jobs.follow_up_at: when to follow up on a pending job.
- notifications: new kind follow_up_due.
- Fees have two types only: expense (the centre's charge plus third-party
  costs) and department. service and third_party fees become expense.
  Receipt snapshots are frozen and are not touched.

Downgrade: restores the former constraints and drops the new table and
column. It cannot tell which pending jobs were once in another status, so
every job stays pending, completed or cancelled (all valid before). Expense
fees become service fees (the former third_party ones included).
follow_up_due notifications are deleted; the status-history rows added
here are kept, as they are valid history.

Revision ID: e2f3a4b5c6d8
Revises: d1e2f3a4b5c7
Create Date: 2026-12-13 12:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e2f3a4b5c6d8"
down_revision: Union[str, Sequence[str], None] = "d1e2f3a4b5c7"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

MERGED_STATUSES = "'in_progress', 'waiting_for_documents', 'submitted'"
OLD_JOB_STATUSES = (
    "'pending', 'in_progress', 'waiting_for_documents', 'submitted', "
    "'completed', 'cancelled'"
)
NEW_JOB_STATUSES = "'pending', 'completed', 'cancelled'"
MIGRATION_REASON = "Job states simplified to pending, completed and cancelled."

OLD_FEE_TYPES = "'service', 'third_party', 'department'"
NEW_FEE_TYPES = "'expense', 'department'"

OLD_KINDS = (
    "'vehicle_expiry', 'job_assigned', 'ocr_failed', 'lookup_captcha', "
    "'task_failed', 'export_ready', 'export_failed', 'birthdays'"
)
NEW_KINDS = OLD_KINDS + ", 'follow_up_due'"


def upgrade() -> None:
    # ----- jobs: three states -----
    op.execute(
        sa.text(
            "INSERT INTO job_status_history (job_id, old_status, new_status, reason) "
            f"SELECT id, status, 'pending', :reason FROM jobs "
            f"WHERE status IN ({MERGED_STATUSES})"
        ).bindparams(reason=MIGRATION_REASON)
    )
    op.execute(f"UPDATE jobs SET status = 'pending' WHERE status IN ({MERGED_STATUSES})")
    op.drop_constraint("ck_jobs_status", "jobs", type_="check")
    op.create_check_constraint(
        "ck_jobs_status", "jobs", f"status IN ({NEW_JOB_STATUSES})"
    )

    # ----- remarks and follow-ups -----
    op.add_column(
        "jobs", sa.Column("follow_up_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.create_index(
        "ix_jobs_follow_up_pending",
        "jobs",
        ["follow_up_at"],
        postgresql_where=sa.text("status = 'pending' AND follow_up_at IS NOT NULL"),
    )
    op.create_table(
        "job_updates",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "job_id",
            sa.Integer(),
            sa.ForeignKey("jobs.id", name="fk_job_updates_job_id_jobs"),
            nullable=False,
        ),
        sa.Column("remark", sa.Text(), nullable=False),
        sa.Column("outcome", sa.String(length=20), nullable=False),
        sa.Column("follow_up_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_by",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_job_updates_created_by_users"),
            nullable=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "outcome IN ('follow_up', 'end_service')", name="ck_job_updates_outcome"
        ),
        sa.CheckConstraint(
            "outcome = 'follow_up' OR follow_up_at IS NULL",
            name="ck_job_updates_follow_up_at",
        ),
    )
    op.create_index("ix_job_updates_job_id_id", "job_updates", ["job_id", "id"])

    op.drop_constraint("ck_notifications_kind", "notifications", type_="check")
    op.create_check_constraint(
        "ck_notifications_kind", "notifications", f"kind IN ({NEW_KINDS})"
    )

    # ----- fees: two types -----
    op.drop_constraint("ck_job_fees_fee_type", "job_fees", type_="check")
    op.execute(
        "UPDATE job_fees SET fee_type = 'expense' "
        "WHERE fee_type IN ('service', 'third_party')"
    )
    op.create_check_constraint(
        "ck_job_fees_fee_type", "job_fees", f"fee_type IN ({NEW_FEE_TYPES})"
    )


def downgrade() -> None:
    op.drop_constraint("ck_job_fees_fee_type", "job_fees", type_="check")
    op.execute("UPDATE job_fees SET fee_type = 'service' WHERE fee_type = 'expense'")
    op.create_check_constraint(
        "ck_job_fees_fee_type", "job_fees", f"fee_type IN ({OLD_FEE_TYPES})"
    )

    op.execute("DELETE FROM notifications WHERE kind = 'follow_up_due'")
    op.drop_constraint("ck_notifications_kind", "notifications", type_="check")
    op.create_check_constraint(
        "ck_notifications_kind", "notifications", f"kind IN ({OLD_KINDS})"
    )

    op.drop_index("ix_job_updates_job_id_id", table_name="job_updates")
    op.drop_table("job_updates")
    op.drop_index("ix_jobs_follow_up_pending", table_name="jobs")
    op.drop_column("jobs", "follow_up_at")

    # Every job is already pending, completed or cancelled: valid before too.
    op.drop_constraint("ck_jobs_status", "jobs", type_="check")
    op.create_check_constraint(
        "ck_jobs_status", "jobs", f"status IN ({OLD_JOB_STATUSES})"
    )
