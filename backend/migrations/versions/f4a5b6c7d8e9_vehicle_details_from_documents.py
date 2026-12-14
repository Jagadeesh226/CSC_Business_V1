"""client Phase 5: vehicle details from documents; VAHAN lookup removed

Owner decisions of 12 Dec 2026:

- No VAHAN website automation. The lookup feature is removed: the
  vehicle_lookups table (results, CAPTCHA images, sealed provider state),
  its background task types (vehicle_expiry_lookup, vehicle_mobile_lookup),
  the lookup_captcha notification kind and notifications.vehicle_lookup_id,
  and vehicles.challan_status / challan_checked_at (only the lookup filled
  them). Tasks and notifications of the removed kinds are deleted.
  Validity dates the lookup recorded stay in the history with source
  'lookup'.
- Vehicle details come from documents: new optional vehicle columns
  vehicle_class, fuel_type, registration_date, registering_authority,
  emission_norm, hypothecated, vehicle_status.
- A new expiry type, national_permit (dates and reminders).
- A vehicle status screenshot (from a vehicle-search app) proposes those
  details and validity dates for one of the customer's vehicles: new
  document type role 'vehicle_status_screenshot', the document type
  VEHICLE_STATUS_SCREENSHOT (needs no checking; its reading is checked in
  the vehicle reading instead), vehicle_intakes.kind, and a new reading
  status 'mismatch' (the screenshot is for another vehicle).

Downgrade: restores the lookup table (empty), task types, notification
kind and column, and the challan columns (every vehicle 'unknown', never
checked). It cannot bring back deleted lookups, their tasks or
notifications, or challan statuses. National permit dates and reminders
are deleted. Screenshot readings are deleted; the screenshot document
type is deleted if no document uses it, else it loses its vehicle role.
The new vehicle columns are dropped with their values.

Revision ID: f4a5b6c7d8e9
Revises: e2f3a4b5c6d8
Create Date: 2026-12-13 18:00:00.000000

"""

import json
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "f4a5b6c7d8e9"
down_revision: Union[str, Sequence[str], None] = "e2f3a4b5c6d8"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

LOOKUP_TASKS = "'vehicle_expiry_lookup', 'vehicle_mobile_lookup'"
OLD_TASK_TYPES = (
    "'document_ocr', 'vehicle_expiry_lookup', 'vehicle_mobile_lookup', "
    "'report_export', 'document_read_ocr'"
)
NEW_TASK_TYPES = "'document_ocr', 'report_export', 'document_read_ocr'"

OLD_KINDS = (
    "'vehicle_expiry', 'job_assigned', 'ocr_failed', 'lookup_captcha', "
    "'task_failed', 'export_ready', 'export_failed', 'birthdays', 'follow_up_due'"
)
NEW_KINDS = (
    "'vehicle_expiry', 'job_assigned', 'ocr_failed', "
    "'task_failed', 'export_ready', 'export_failed', 'birthdays', 'follow_up_due'"
)

OLD_EXPIRY_TYPES = "'insurance', 'pucc', 'fitness', 'tax', 'permit'"
NEW_EXPIRY_TYPES = OLD_EXPIRY_TYPES + ", 'national_permit'"

OLD_ROLES = "'registration_certificate'"
NEW_ROLES = "'registration_certificate', 'vehicle_status_screenshot'"

OLD_INTAKE_STATUSES = "'applied', 'no_changes', 'needs_check', 'conflict', 'resolved'"
NEW_INTAKE_STATUSES = OLD_INTAKE_STATUSES + ", 'mismatch'"

SCREENSHOT_CODE = "VEHICLE_STATUS_SCREENSHOT"
SCREENSHOT_FIELDS = [
    {"key": "registration_number", "label": "Vehicle Number"},
    {"key": "registering_authority", "label": "Registering Authority"},
    {"key": "vehicle_class", "label": "Vehicle Class"},
    {"key": "fuel_type", "label": "Fuel Type"},
    {"key": "emission_norm", "label": "Emission Norm"},
    {"key": "hypothecated", "label": "Hypothecated"},
    {"key": "vehicle_status", "label": "Vehicle Status"},
    {"key": "registration_date", "label": "Registration Date"},
    {"key": "fitness_valid_until", "label": "Fitness Valid UpTo"},
    {"key": "tax_valid_until", "label": "Tax Valid UpTo"},
    {"key": "insurance_valid_until", "label": "Insurance Valid UpTo"},
    {"key": "pucc_valid_until", "label": "PUCC Valid UpTo"},
    {"key": "permit_valid_until", "label": "Permit Valid UpTo"},
    {"key": "national_permit_valid_until", "label": "National Permit Valid UpTo"},
]

NEW_VEHICLE_COLUMNS = (
    ("vehicle_class", sa.String(length=100)),
    ("fuel_type", sa.String(length=50)),
    ("registration_date", sa.Date()),
    ("registering_authority", sa.String(length=150)),
    ("emission_norm", sa.String(length=50)),
    ("hypothecated", sa.Boolean()),
    ("vehicle_status", sa.String(length=50)),
)


def _replace_check(table: str, name: str, condition: str) -> None:
    op.drop_constraint(name, table, type_="check")
    op.create_check_constraint(name, table, condition)


def upgrade() -> None:
    # ----- the VAHAN lookup goes -----
    op.execute("DELETE FROM notifications WHERE kind = 'lookup_captcha'")
    _replace_check("notifications", "ck_notifications_kind", f"kind IN ({NEW_KINDS})")
    op.drop_index("ix_notifications_vehicle_lookup_id", table_name="notifications")
    op.drop_constraint(
        "fk_notifications_vehicle_lookup", "notifications", type_="foreignkey"
    )
    op.drop_column("notifications", "vehicle_lookup_id")

    op.execute(f"DELETE FROM background_tasks WHERE task_type IN ({LOOKUP_TASKS})")
    _replace_check(
        "background_tasks",
        "ck_background_tasks_type",
        f"task_type IN ({NEW_TASK_TYPES})",
    )

    op.drop_index("uq_vehicle_lookups_active", table_name="vehicle_lookups")
    op.drop_index("ix_vehicle_lookups_vehicle_id", table_name="vehicle_lookups")
    op.drop_index("ix_vehicle_lookups_status", table_name="vehicle_lookups")
    op.drop_table("vehicle_lookups")

    op.drop_constraint("ck_vehicles_challan_status", "vehicles", type_="check")
    op.drop_column("vehicles", "challan_checked_at")
    op.drop_column("vehicles", "challan_status")

    # ----- vehicle details from documents -----
    for name, type_ in NEW_VEHICLE_COLUMNS:
        op.add_column("vehicles", sa.Column(name, type_, nullable=True))

    _replace_check(
        "vehicle_expiries",
        "ck_vehicle_expiries_type",
        f"expiry_type IN ({NEW_EXPIRY_TYPES})",
    )
    _replace_check(
        "vehicle_reminders",
        "ck_vehicle_reminders_type",
        f"expiry_type IN ({NEW_EXPIRY_TYPES})",
    )

    _replace_check(
        "document_types",
        "ck_document_types_vehicle_role",
        f"vehicle_role IS NULL OR vehicle_role IN ({NEW_ROLES})",
    )
    op.add_column(
        "vehicle_intakes",
        sa.Column(
            "kind",
            sa.String(length=40),
            server_default="registration_certificate",
            nullable=False,
        ),
    )
    op.create_check_constraint(
        "ck_vehicle_intakes_kind",
        "vehicle_intakes",
        f"kind IN ({NEW_ROLES})",
    )
    _replace_check(
        "vehicle_intakes",
        "ck_vehicle_intakes_status",
        f"status IN ({NEW_INTAKE_STATUSES})",
    )

    # The screenshot document type, unless the owner already made one with
    # this code.
    op.execute(
        sa.text(
            "INSERT INTO document_types (code, name, description, sensitivity, "
            "ocr_fields, vehicle_role, needs_verification, is_active, sort_order) "
            "SELECT :code, :name, :description, 'normal', "
            "CAST(:fields AS JSONB), 'vehicle_status_screenshot', false, true, "
            "COALESCE(MAX(sort_order), 0) + 1 FROM document_types "
            "ON CONFLICT (code) DO NOTHING"
        ).bindparams(
            code=SCREENSHOT_CODE,
            name="Vehicle status screenshot",
            description=(
                "A phone screenshot (PNG or JPEG) of a vehicle-search app. Its "
                "validity dates and details are offered for the vehicle with "
                "the same number; the owner name on it is never used."
            ),
            fields=json.dumps(SCREENSHOT_FIELDS),
        )
    )


def downgrade() -> None:
    # ----- vehicle details from documents -----
    op.execute(
        "DELETE FROM document_types t WHERE t.code = 'VEHICLE_STATUS_SCREENSHOT' "
        "AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.document_type_id = t.id) "
        "AND NOT EXISTS (SELECT 1 FROM service_document_requirements r "
        "WHERE r.document_type_id = t.id) "
        "AND NOT EXISTS (SELECT 1 FROM job_checklist_items i "
        "WHERE i.document_type_id = t.id)"
    )
    op.execute(
        "UPDATE document_types SET vehicle_role = NULL "
        "WHERE vehicle_role = 'vehicle_status_screenshot'"
    )
    op.execute("DELETE FROM vehicle_intakes WHERE kind <> 'registration_certificate'")
    _replace_check(
        "vehicle_intakes",
        "ck_vehicle_intakes_status",
        f"status IN ({OLD_INTAKE_STATUSES})",
    )
    op.drop_constraint("ck_vehicle_intakes_kind", "vehicle_intakes", type_="check")
    op.drop_column("vehicle_intakes", "kind")
    _replace_check(
        "document_types",
        "ck_document_types_vehicle_role",
        f"vehicle_role IS NULL OR vehicle_role IN ({OLD_ROLES})",
    )

    op.execute(
        "DELETE FROM notifications n USING vehicle_reminders r "
        "WHERE n.reminder_id = r.id AND r.expiry_type = 'national_permit'"
    )
    op.execute("DELETE FROM vehicle_reminders WHERE expiry_type = 'national_permit'")
    op.execute("DELETE FROM vehicle_expiries WHERE expiry_type = 'national_permit'")
    _replace_check(
        "vehicle_reminders",
        "ck_vehicle_reminders_type",
        f"expiry_type IN ({OLD_EXPIRY_TYPES})",
    )
    _replace_check(
        "vehicle_expiries",
        "ck_vehicle_expiries_type",
        f"expiry_type IN ({OLD_EXPIRY_TYPES})",
    )
    for name, _ in reversed(NEW_VEHICLE_COLUMNS):
        op.drop_column("vehicles", name)

    # ----- the VAHAN lookup's schema comes back, empty -----
    op.add_column(
        "vehicles",
        sa.Column(
            "challan_status",
            sa.String(length=20),
            server_default=sa.text("'unknown'"),
            nullable=False,
        ),
    )
    op.add_column(
        "vehicles",
        sa.Column("challan_checked_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_check_constraint(
        "ck_vehicles_challan_status",
        "vehicles",
        "challan_status IN ('unknown', 'none', 'pending')",
    )

    op.create_table(
        "vehicle_lookups",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("vehicle_id", sa.Integer(), nullable=False),
        sa.Column("requested_by", sa.Integer(), nullable=True),
        sa.Column("status", sa.String(length=30), nullable=False),
        sa.Column("provider", sa.String(length=50), nullable=True),
        sa.Column("round", sa.Integer(), server_default="1", nullable=False),
        sa.Column("result", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("failure_reason", sa.String(length=300), nullable=True),
        sa.Column("captcha_png", sa.LargeBinary(), nullable=True),
        sa.Column(
            "captcha_expires_at", sa.DateTime(timezone=True), nullable=True
        ),
        sa.Column("state_sealed", sa.LargeBinary(), nullable=True),
        sa.Column("captcha_answer_sealed", sa.LargeBinary(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "status IN ('queued', 'waiting_for_captcha', 'completed', 'failed', "
            "'expired')",
            name="ck_vehicle_lookups_status",
        ),
        sa.ForeignKeyConstraint(["requested_by"], ["users.id"]),
        sa.ForeignKeyConstraint(["vehicle_id"], ["vehicles.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_vehicle_lookups_status", "vehicle_lookups", ["status"], unique=False
    )
    op.create_index(
        "ix_vehicle_lookups_vehicle_id", "vehicle_lookups", ["vehicle_id"], unique=False
    )
    op.create_index(
        "uq_vehicle_lookups_active",
        "vehicle_lookups",
        ["vehicle_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('queued', 'waiting_for_captcha')"),
    )

    _replace_check(
        "background_tasks",
        "ck_background_tasks_type",
        f"task_type IN ({OLD_TASK_TYPES})",
    )

    op.add_column(
        "notifications", sa.Column("vehicle_lookup_id", sa.Integer(), nullable=True)
    )
    op.create_foreign_key(
        "fk_notifications_vehicle_lookup",
        "notifications",
        "vehicle_lookups",
        ["vehicle_lookup_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(
        "ix_notifications_vehicle_lookup_id",
        "notifications",
        ["vehicle_lookup_id"],
        unique=False,
    )
    _replace_check("notifications", "ck_notifications_kind", f"kind IN ({OLD_KINDS})")
