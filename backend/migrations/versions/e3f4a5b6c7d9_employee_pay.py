"""employees' monthly pay: salary, bonus and extra money

Client change, 25 Dec 2026: an admin sets every employee's salary, and at the
end of a month sees what to pay: the salary, the bonus for reaching the
target, and any extra money with a compliment or something to improve.

- ``employee_salaries``: the monthly salary of a person from a month on.
- ``employee_bonuses`` becomes ``employee_pays``: one record per person and
  month with everything that was paid. A bonus given before this keeps its
  amount and note (as the compliment); its salary and extra money are 0.
- notifications: kind 'paid'.

Downgrade: salaries are dropped and notifications of the new kind deleted.
Of a pay only its bonus is kept (salary, extra money and what to improve are
lost), and a pay without a bonus is deleted: the old table cannot hold it.
Make a backup first.

Revision ID: e3f4a5b6c7d9
Revises: d2e3f4a5b6c8
Create Date: 2026-12-25 22:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e3f4a5b6c7d9"
down_revision: Union[str, Sequence[str], None] = "d2e3f4a5b6c8"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD_KINDS = (
    "'vehicle_expiry', 'job_assigned', 'ocr_failed', "
    "'task_failed', 'export_ready', 'export_failed', 'birthdays', "
    "'follow_up_due', 'vehicle_reading_mismatch', "
    "'target_reached', 'bonus_due', 'bonus_given'"
)
ADDED_KINDS = "'paid'"

# (what it is called on employee_bonuses, on employee_pays)
CONSTRAINTS = [
    ("employee_bonuses_pkey", "employee_pays_pkey"),
    ("fk_employee_bonuses_user", "fk_employee_pays_user"),
    ("fk_employee_bonuses_given_by", "fk_employee_pays_paid_by"),
    ("fk_employee_bonuses_cancelled_by", "fk_employee_pays_cancelled_by"),
    ("ck_employee_bonuses_month", "ck_employee_pays_month"),
    ("ck_employee_bonuses_cancelled", "ck_employee_pays_cancelled"),
]
COLUMNS = [
    ("calculated_amount", "calculated_bonus"),
    ("amount", "bonus"),
    ("note", "compliment"),
    ("given_by", "paid_by"),
    ("given_at", "paid_at"),
]


def _notification_kinds(kinds: str) -> None:
    op.drop_constraint("ck_notifications_kind", "notifications", type_="check")
    op.create_check_constraint(
        "ck_notifications_kind", "notifications", f"kind IN ({kinds})"
    )


def upgrade() -> None:
    op.create_table(
        "employee_salaries",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "user_id",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_employee_salaries_user"),
            nullable=False,
        ),
        sa.Column("month", sa.Date(), nullable=False),
        sa.Column("amount", sa.Numeric(12, 2), nullable=False),
        sa.Column(
            "set_by",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_employee_salaries_set_by"),
            nullable=False,
        ),
        sa.Column(
            "set_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.UniqueConstraint("user_id", "month", name="uq_employee_salaries_month"),
        sa.CheckConstraint(
            "EXTRACT(DAY FROM month) = 1", name="ck_employee_salaries_month"
        ),
        sa.CheckConstraint("amount >= 0", name="ck_employee_salaries_amount"),
    )

    table = "employee_pays"
    op.drop_constraint("ck_employee_bonuses_amount", "employee_bonuses", type_="check")
    op.drop_constraint("ck_employee_bonuses_reached", "employee_bonuses", type_="check")
    op.rename_table("employee_bonuses", table)
    op.execute("ALTER SEQUENCE employee_bonuses_id_seq RENAME TO employee_pays_id_seq")
    for old, new in CONSTRAINTS:
        op.execute(f"ALTER TABLE {table} RENAME CONSTRAINT {old} TO {new}")
    op.execute(
        "ALTER INDEX uq_employee_bonuses_standing RENAME TO uq_employee_pays_standing"
    )
    for old, new in COLUMNS:
        op.alter_column(table, old, new_column_name=new)
    op.alter_column(table, "bonus", type_=sa.Numeric(16, 2))
    op.alter_column(table, "calculated_bonus", type_=sa.Numeric(16, 2))
    op.add_column(table, sa.Column("improvement", sa.String(500)))
    for column, value in (("salary", "0"), ("extra", "0"), ("total", "bonus")):
        op.add_column(table, sa.Column(column, sa.Numeric(16, 2)))
        op.execute(f"UPDATE {table} SET {column} = {value}")
        op.alter_column(table, column, nullable=False)
    op.create_check_constraint(
        "ck_employee_pays_amounts",
        table,
        "salary >= 0 AND bonus >= 0 AND extra >= 0 AND total > 0 "
        "AND total = salary + bonus + extra",
    )
    op.create_check_constraint(
        "ck_employee_pays_bonus",
        table,
        "bonus = 0 OR completed_jobs >= monthly_target",
    )
    _notification_kinds(f"{OLD_KINDS}, {ADDED_KINDS}")


def downgrade() -> None:
    table = "employee_pays"
    op.execute(f"DELETE FROM notifications WHERE kind IN ({ADDED_KINDS})")
    _notification_kinds(OLD_KINDS)

    op.drop_constraint("ck_employee_pays_bonus", table, type_="check")
    op.drop_constraint("ck_employee_pays_amounts", table, type_="check")
    for column in ("total", "extra", "salary", "improvement"):
        op.drop_column(table, column)
    op.execute(f"DELETE FROM {table} WHERE bonus = 0")
    op.alter_column(table, "calculated_bonus", type_=sa.Numeric(12, 2))
    op.alter_column(table, "bonus", type_=sa.Numeric(12, 2))
    for old, new in COLUMNS:
        op.alter_column(table, new, new_column_name=old)
    op.execute(
        "ALTER INDEX uq_employee_pays_standing RENAME TO uq_employee_bonuses_standing"
    )
    for old, new in CONSTRAINTS:
        op.execute(f"ALTER TABLE {table} RENAME CONSTRAINT {new} TO {old}")
    op.execute("ALTER SEQUENCE employee_pays_id_seq RENAME TO employee_bonuses_id_seq")
    op.rename_table(table, "employee_bonuses")
    op.create_check_constraint(
        "ck_employee_bonuses_amount", "employee_bonuses", "amount > 0"
    )
    op.create_check_constraint(
        "ck_employee_bonuses_reached",
        "employee_bonuses",
        "completed_jobs >= monthly_target",
    )
    op.drop_table("employee_salaries")
