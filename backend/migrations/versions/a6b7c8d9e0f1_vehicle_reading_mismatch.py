"""client Phase 5 review fixes: mismatch notification; screenshot type

Review of the vehicles tab (13 Dec 2026), owner decisions:

- S-1: a vehicle status screenshot whose number matches no vehicle tells
  its uploader: new notification kind 'vehicle_reading_mismatch'.
- N-8: f4a5b6c7d8e9 seeds the VEHICLE_STATUS_SCREENSHOT document type with
  ON CONFLICT DO NOTHING, so an existing type with that code (made by the
  owner, with no vehicle role) was kept as it was and no type had the
  screenshot role. When no type has the role: the existing type gets it
  (with the screenshot's fields, no check) only if it holds no documents;
  otherwise a new type is made with a distinct code
  (VEHICLE_STATUS_SCREENSHOT_2, or the next free number).

Downgrade: notifications of the new kind are deleted and the kind is
refused again. A type made here with a distinct code is deleted if nothing
uses it; a role given here stays (f4a5b6c7d8e9's downgrade removes it).

Revision ID: a6b7c8d9e0f1
Revises: f4a5b6c7d8e9
Create Date: 2026-12-13 22:00:00.000000

"""

import json
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a6b7c8d9e0f1"
down_revision: Union[str, Sequence[str], None] = "f4a5b6c7d8e9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD_KINDS = (
    "'vehicle_expiry', 'job_assigned', 'ocr_failed', "
    "'task_failed', 'export_ready', 'export_failed', 'birthdays', 'follow_up_due'"
)
NEW_KINDS = OLD_KINDS + ", 'vehicle_reading_mismatch'"

ROLE = "vehicle_status_screenshot"
SCREENSHOT_CODE = "VEHICLE_STATUS_SCREENSHOT"
# Same as f4a5b6c7d8e9 (a test checks both against the app's reader).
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
DESCRIPTION = (
    "A phone screenshot (PNG or JPEG) of a vehicle-search app. Its validity "
    "dates and details are offered for the vehicle with the same number; "
    "the owner name on it is never used."
)


def _replace_check(table: str, name: str, condition: str) -> None:
    op.drop_constraint(name, table, type_="check")
    op.create_check_constraint(name, table, condition)


def _screenshot_type() -> None:
    bind = op.get_bind()
    if bind.scalar(
        sa.text("SELECT EXISTS (SELECT 1 FROM document_types WHERE vehicle_role = :r)"),
        {"r": ROLE},
    ):
        return
    fields = json.dumps(SCREENSHOT_FIELDS)
    existing = bind.execute(
        sa.text("SELECT id FROM document_types WHERE code = :c"),
        {"c": SCREENSHOT_CODE},
    ).first()
    if existing is not None and not bind.scalar(
        sa.text("SELECT EXISTS (SELECT 1 FROM documents WHERE document_type_id = :t)"),
        {"t": existing.id},
    ):
        bind.execute(
            sa.text(
                "UPDATE document_types SET vehicle_role = :r, "
                "ocr_fields = CAST(:fields AS JSONB), needs_verification = false "
                "WHERE id = :t"
            ),
            {"r": ROLE, "fields": fields, "t": existing.id},
        )
        return
    code = SCREENSHOT_CODE
    number = 1
    while bind.scalar(
        sa.text("SELECT EXISTS (SELECT 1 FROM document_types WHERE code = :c)"),
        {"c": code},
    ):
        number += 1
        code = f"{SCREENSHOT_CODE}_{number}"
    bind.execute(
        sa.text(
            "INSERT INTO document_types (code, name, description, sensitivity, "
            "ocr_fields, vehicle_role, needs_verification, is_active, sort_order) "
            "SELECT :code, :name, :description, 'normal', "
            "CAST(:fields AS JSONB), :r, false, true, "
            "COALESCE(MAX(sort_order), 0) + 1 FROM document_types"
        ),
        {
            "code": code,
            "name": "Vehicle status screenshot"
            + ("" if number == 1 else f" ({number})"),
            "description": DESCRIPTION,
            "fields": fields,
            "r": ROLE,
        },
    )


def upgrade() -> None:
    _replace_check("notifications", "ck_notifications_kind", f"kind IN ({NEW_KINDS})")
    _screenshot_type()


def downgrade() -> None:
    op.execute(
        "DELETE FROM document_types t WHERE t.vehicle_role = 'vehicle_status_screenshot' "
        "AND t.code LIKE 'VEHICLE\\_STATUS\\_SCREENSHOT\\_%' "
        "AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.document_type_id = t.id) "
        "AND NOT EXISTS (SELECT 1 FROM service_document_requirements r "
        "WHERE r.document_type_id = t.id) "
        "AND NOT EXISTS (SELECT 1 FROM job_checklist_items i "
        "WHERE i.document_type_id = t.id)"
    )
    op.execute("DELETE FROM notifications WHERE kind = 'vehicle_reading_mismatch'")
    _replace_check("notifications", "ck_notifications_kind", f"kind IN ({OLD_KINDS})")
