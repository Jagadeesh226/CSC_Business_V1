"""vehicle reminders in three stages: 20, 10 and 5 days before an expiry

Owner decision (Dec 2026 client change): an expiry is reminded 20 days
before, again 10 days before and again 5 days before, instead of once up
to 30 days before. Each stage is its own reminder, so the one-per-expiry
unique constraint becomes one per expiry and stage.

Existing reminders get the stage matching the days that were left when
they were created (centre's calendar, Asia/Kolkata): 5 or fewer -> 5,
6 to 10 -> 10, more -> 20. Every existing row is unique per expiry, so it
stays unique per expiry and stage.

Downgrade: keeps the newest reminder of each expiry (vehicle, type, date)
and deletes the older stages and their notifications, so the former
one-per-expiry constraint can come back; then drops the column.

Revision ID: b3c4d5e6f7a9
Revises: a7b8c9d0e1f3
Create Date: 2026-12-21 10:00:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "b3c4d5e6f7a9"
down_revision: Union[str, Sequence[str], None] = "a7b8c9d0e1f3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("vehicle_reminders", sa.Column("stage", sa.SmallInteger()))
    op.execute(
        """
        UPDATE vehicle_reminders
        SET stage = CASE
            WHEN valid_until - (created_at AT TIME ZONE 'Asia/Kolkata')::date <= 5
                THEN 5
            WHEN valid_until - (created_at AT TIME ZONE 'Asia/Kolkata')::date <= 10
                THEN 10
            ELSE 20
        END
        """
    )
    op.alter_column("vehicle_reminders", "stage", nullable=False)
    op.create_check_constraint(
        "ck_vehicle_reminders_stage", "vehicle_reminders", "stage IN (20, 10, 5)"
    )
    op.drop_constraint(
        "uq_vehicle_reminders_event", "vehicle_reminders", type_="unique"
    )
    op.create_unique_constraint(
        "uq_vehicle_reminders_event_stage",
        "vehicle_reminders",
        ["vehicle_id", "expiry_type", "valid_until", "stage"],
    )


def downgrade() -> None:
    # Older stages of the same expiry (all but the newest row) go.
    older = """
        SELECT id FROM (
            SELECT id, row_number() OVER (
                PARTITION BY vehicle_id, expiry_type, valid_until
                ORDER BY id DESC
            ) AS n
            FROM vehicle_reminders
        ) ranked
        WHERE n > 1
    """
    op.execute(f"DELETE FROM notifications WHERE reminder_id IN ({older})")
    op.execute(f"DELETE FROM vehicle_reminders WHERE id IN ({older})")
    op.drop_constraint(
        "uq_vehicle_reminders_event_stage", "vehicle_reminders", type_="unique"
    )
    op.create_unique_constraint(
        "uq_vehicle_reminders_event",
        "vehicle_reminders",
        ["vehicle_id", "expiry_type", "valid_until"],
    )
    op.drop_constraint("ck_vehicle_reminders_stage", "vehicle_reminders", type_="check")
    op.drop_column("vehicle_reminders", "stage")
