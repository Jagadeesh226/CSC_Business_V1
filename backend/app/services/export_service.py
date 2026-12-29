"""Excel exports (Phase 4.3: vehicles; electricity bills, 27 Dec 2026).

Rules (AGENTS.md, decisions.md section 13, owner decisions):
- Built from PostgreSQL; the spreadsheet is never a source of data.
- Respects access: employees export only vehicles they may see.
- Chassis, engine and mobile numbers are written in full (owner decision,
  12 Dec 2026: nothing is masked, exports included).
  ``include_whatsapp=false`` leaves the WhatsApp links out, and the choice
  is audited.
- Formula injection: every text cell is written as text, never a formula;
  text a spreadsheet could read as one (starting with = + - @, a tab or a
  carriage return) also gets a leading apostrophe, which keeps it inert if
  the file is later saved as CSV. Characters a spreadsheet cannot hold
  (control characters) are removed.
- Every export is audited with its filters and row count.
- Built in openpyxl's streaming (write-only) mode to keep memory low.
"""

import io
import re
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Font
from openpyxl.utils import get_column_letter
from sqlalchemy import exists, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.whatsapp import link, renewal_message, whatsapp_number
from app.models import Customer, ServiceCategory, User, Vehicle, VehicleExpiry
from app.repositories import electricity_repository, vehicle_repository
from app.repositories.document_repository import users_by_id
from app.repositories.readiness_repository import BUSINESS_TIMEZONE, business_today
from app.schemas.electricity import BillState
from app.schemas.reminder import EXPIRY_LABELS
from app.schemas.vehicle import VehicleCategory
from app.services import (
    audit_service,
    electricity_service,
    job_service,
    vehicle_service,
)
from app.services.errors import BusinessRuleError
from app.services.integration.electricity import FIELDS

MAX_ROWS = 20_000
DUE_WINDOW_DAYS = 30
FORMULA_STARTS = ("=", "+", "-", "@", "\t", "\r")
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
CATEGORY_LABELS = {
    "two_wheeler": "Two-wheeler",
    "private_four_wheeler": "Private four-wheeler",
    "commercial": "Commercial",
    "other": "Other",
}


def safe_text(value: object) -> object:
    """Text safe for a spreadsheet cell: control characters removed, and a
    leading apostrophe when it could be read as a formula. Non-text values
    are returned unchanged."""
    if not isinstance(value, str):
        return value
    value = ILLEGAL_CHARACTERS_RE.sub("", value)
    if value.startswith(FORMULA_STARTS):
        return "'" + value
    return value


def _cell(ws, value) -> WriteOnlyCell:
    cell = WriteOnlyCell(ws, value=safe_text(value))
    if isinstance(value, str):
        cell.data_type = "s"  # never a formula, whatever it starts with
    elif isinstance(value, date):
        # Small letters: Apple Numbers reads DD as the day of the year and YYYY
        # as the year of the week (15-12-2026 was shown as 349-12-2026).
        cell.number_format = "dd-mm-yyyy"
    return cell


def _message(vehicle, customer, expiries, today, window: int) -> str | None:
    """What the WhatsApp link says: the expiries due (expired or within the
    window), or else the next one; None when the vehicle has no dates."""
    dated = sorted(
        (e for e in expiries if e.valid_until is not None),
        key=lambda e: (e.valid_until, e.expiry_type),
    )
    if not dated:
        return None
    due = [e for e in dated if (e.valid_until - today).days <= window]
    chosen = due or dated[:1]
    items = [
        (EXPIRY_LABELS[e.expiry_type], e.valid_until, (e.valid_until - today).days)
        for e in chosen
    ]
    return renewal_message(
        customer.name, vehicle.registration_number, items, get_settings().centre_name
    )


def _contact(vehicle: Vehicle, customer: Customer) -> tuple[str | None, str | None]:
    """(number shown, WhatsApp number): the same number the link uses, so
    the Mobile column never points at a different one."""
    for phone in (vehicle.contact_phone, customer.phone):
        number = whatsapp_number(phone)
        if number:
            return phone, number
    return vehicle.contact_phone or customer.phone, None


def vehicles_xlsx(
    db: Session,
    viewer: User,
    *,
    category: VehicleCategory | None = None,
    due_within_days: int | None = None,
    include_inactive: bool = False,
    customer_id: int | None = None,
    include_whatsapp: bool = True,
) -> tuple[str, bytes, int]:
    """Download now: (filename, file bytes, rows), audited and committed."""
    filename, data, count = build_vehicles(
        db,
        viewer,
        category=category,
        due_within_days=due_within_days,
        include_inactive=include_inactive,
        customer_id=customer_id,
        include_whatsapp=include_whatsapp,
    )
    audit_service.record(
        db,
        action="vehicles_exported",
        entity_type="export",
        entity_id=None,
        user_id=viewer.id,
        details={
            "rows": count,
            "category": category.value if category else None,
            "due_within_days": due_within_days,
            "include_inactive": include_inactive,
            "customer_id": customer_id,
            "include_whatsapp": include_whatsapp,
        },
    )
    db.commit()
    return filename, data, count


def _too_many(what: str, max_rows: int) -> BusinessRuleError:
    return BusinessRuleError(
        f"More than {max_rows} {what} match; narrow the export with filters."
    )


def _header(ws, headers: list[str]) -> None:
    ws.freeze_panes = "A2"
    for col in range(1, len(headers) + 1):
        ws.column_dimensions[get_column_letter(col)].width = 18
    bold = Font(bold=True)
    cells = []
    for title in headers:
        cell = WriteOnlyCell(ws, value=title)
        cell.font = bold
        cells.append(cell)
    ws.append(cells)


def _about(wb, viewer: User, details: list[tuple[str, object]]) -> None:
    _about_named(wb, viewer.name, details)


def _about_named(wb, viewer_name: str, details: list[tuple[str, object]]) -> None:
    """Export details on their own sheet, out of the way of sorting."""
    about = wb.create_sheet("About")
    exported_at = datetime.now(ZoneInfo(BUSINESS_TIMEZONE))
    for label, value in (
        ("Exported at (IST)", exported_at.strftime("%d-%m-%Y %H:%M")),
        ("Exported by", viewer_name),
        *details,
    ):
        about.append([_cell(about, label), _cell(about, value)])


def build_vehicles(
    db: Session,
    viewer: User,
    *,
    category: VehicleCategory | None = None,
    due_within_days: int | None = None,
    include_inactive: bool = False,
    customer_id: int | None = None,
    include_whatsapp: bool = True,
    max_rows: int | None = None,
) -> tuple[str, bytes, int]:
    """(filename, file bytes, rows) for the vehicles the viewer may see.
    Builds only: no audit, no commit (the worker cannot commit)."""
    max_rows = max_rows or MAX_ROWS  # read now: the limit can be changed
    today = business_today(db)
    conditions = []
    if not job_service.is_admin(viewer):
        conditions.append(vehicle_repository.visible_to(viewer.id))
    if not include_inactive:
        conditions.append(Vehicle.is_active.is_(True))
    if category is not None:
        conditions.append(Vehicle.category == category.value)
    if customer_id is not None:
        conditions.append(Vehicle.customer_id == customer_id)
    if due_within_days is not None:
        conditions.append(
            exists().where(
                VehicleExpiry.vehicle_id == Vehicle.id,
                VehicleExpiry.is_current.is_(True),
                VehicleExpiry.valid_until <= today + timedelta(days=due_within_days),
            )
        )
    rows = db.execute(
        select(Vehicle, Customer)
        .join(Customer, Customer.id == Vehicle.customer_id)
        .where(*conditions)
        .order_by(Vehicle.registration_key, Vehicle.id)
        .limit(max_rows + 1)
    ).all()
    if len(rows) > max_rows:
        raise _too_many("vehicles", max_rows)
    vehicles = [v for v, _ in rows]
    expiries: dict = {}
    users: dict = {}
    for start in range(0, len(vehicles), EXPORT_CHUNK):
        chunk = vehicles[start : start + EXPORT_CHUNK]
        expiries.update(vehicle_repository.current_expiries(db, [v.id for v in chunk]))
        users.update(users_by_id(db, {v.assigned_to for v in chunk}))
    window = max(DUE_WINDOW_DAYS, due_within_days or 0)

    wb = Workbook(write_only=True)
    ws = wb.create_sheet("Vehicles")
    headers = [
        "Registration no.",
        "Category",
        "Customer ID",
        "Customer name",
        "Mobile",
        "Owner name (RC)",
        "Chassis no.",
        "Engine no.",
        "Responsible",
    ]
    for label in EXPIRY_LABELS.values():
        headers += [f"{label} valid until", f"{label} days left"]
    headers += ["Active"]
    if include_whatsapp:
        headers.append("WhatsApp")
    _header(ws, headers)

    for vehicle, customer in rows:
        current = {e.expiry_type: e for e in expiries[vehicle.id]}
        responsible = users.get(vehicle.assigned_to)
        shown_phone, number = _contact(vehicle, customer)
        values = [
            vehicle.registration_number,
            CATEGORY_LABELS.get(vehicle.category, vehicle.category),
            customer.id,
            customer.name,
            shown_phone,
            vehicle.owner_name,
            vehicle_service.identifier_value(vehicle, "chassis"),
            vehicle_service.identifier_value(vehicle, "engine"),
            responsible.name if responsible else None,
        ]
        for kind in EXPIRY_LABELS:
            e = current.get(kind)
            until = e.valid_until if e is not None else None
            values += [until, (until - today).days if until else None]
        values.append("Yes" if vehicle.is_active else "No")
        cells = [_cell(ws, value) for value in values]
        if include_whatsapp:
            message = _message(vehicle, customer, expiries[vehicle.id], today, window)
            wa = WriteOnlyCell(
                ws, value="Open WhatsApp" if number and message else None
            )
            if number and message:
                wa.hyperlink = link(number, message)
                wa.style = "Hyperlink"
            cells.append(wa)
        ws.append(cells)

    _about(
        wb,
        viewer,
        [
            ("Vehicles", len(rows)),
            ("Category", CATEGORY_LABELS[category.value] if category else "All"),
            (
                "Due within days",
                due_within_days if due_within_days is not None else "All",
            ),
            ("Inactive included", "Yes" if include_inactive else "No"),
        ],
    )
    out = io.BytesIO()
    wb.save(out)
    # The name says which vehicles are inside, so two files are not mixed up.
    what = f"vehicles-{category.value.replace('_', '-')}" if category else "vehicles"
    return f"{what}-{today.strftime('%Y%m%d')}.xlsx", out.getvalue(), len(rows)


# ---------- jobs (Phase 5.2) ----------

JOB_STATUS_LABELS = {
    "pending": "Pending",
    "completed": "Completed",
    "cancelled": "Cancelled",
}
PAYMENT_LABELS = {
    "no_fees": "No fees",
    "unpaid": "Unpaid",
    "partial": "Partly paid",
    "paid": "Paid",
    "overpaid": "Overpaid",
}
# Rows read at a time (also keeps every IN list far below PostgreSQL's
# 65,535 bind parameters).
EXPORT_CHUNK = 500


def _in_a_filename(name: str) -> str:
    """A name typed by staff as part of a file name: plain letters and digits."""
    return re.sub(r"[^a-z0-9]+", "-", name.lower())[:40].strip("-")


def build_jobs(
    db: Session,
    viewer: User,
    *,
    max_rows: int,
    category_id: int | None = None,
    **filters,
) -> tuple[str, bytes, int]:
    """(filename, file bytes, rows) for the jobs the viewer may see, with
    the same filters as the jobs list. Builds only: no audit, no commit.

    The matching ids are taken in one query, so the file is one consistent
    list (no job twice or missing while others change); the rows are then
    read in chunks, and the session is cleared after each one."""
    job_ids = job_service.export_job_ids(
        db, viewer, limit=max_rows + 1, category_id=category_id, **filters
    )
    if len(job_ids) > max_rows:
        raise _too_many("jobs", max_rows)
    viewer_name = viewer.name
    category = db.get(ServiceCategory, category_id) if category_id else None
    department = category.name if category else None
    today = business_today(db)
    wb = Workbook(write_only=True)
    ws = wb.create_sheet("Jobs")
    _header(
        ws,
        [
            "Job no.",
            "Created (IST)",
            "Status",
            "Title",
            "Service",
            "Customer ID",
            "Customer name",
            "Mobile",
            "Vehicle",
            "Assigned to",
            "Documents ready",
            "Documents required",
            "Fees (Rs)",
            "Paid (Rs)",
            "Balance (Rs)",
            "Payment",
            "Due date",
            "Follow-up (IST)",
            "Latest remark",
        ],
    )
    ist = ZoneInfo(BUSINESS_TIMEZONE)
    count = 0
    for start in range(0, len(job_ids), EXPORT_CHUNK):
        for job in job_service.reads_for_ids(db, job_ids[start : start + EXPORT_CHUNK]):
            money = job.payment_summary
            progress = job.document_progress
            values = [
                job.job_number,
                job.created_at.astimezone(ist).strftime("%d-%m-%Y %H:%M"),
                JOB_STATUS_LABELS.get(job.status, job.status),
                job.title,
                # Older jobs may have no service (before the catalogue).
                job.service.name if job.service else None,
                job.customer.id,
                job.customer.name,
                job.customer.phone,
                job.vehicle.registration_number if job.vehicle else None,
                ", ".join(a.name for a in job.assignees) or None,
                progress.verified,
                progress.required_total,
                float(money.fees_total),
                float(money.paid),
                float(money.balance),
                PAYMENT_LABELS.get(money.state, money.state),
                job.due_date,
                job.follow_up_at.astimezone(ist).strftime("%d-%m-%Y %H:%M")
                if job.follow_up_at
                else None,
                job.latest_remark,
            ]
            ws.append([_cell(ws, value) for value in values])
            count += 1
        db.expunge_all()  # keep memory flat over large exports
    _about_named(
        wb,
        viewer_name,
        [("Jobs", count), ("Department", department or "All")]
        + [
            (name.replace("_", " ").capitalize(), str(getattr(value, "value", value)))
            for name, value in sorted(filters.items())
            if value not in (None, False)
        ],
    )
    out = io.BytesIO()
    wb.save(out)
    # The name says which jobs are inside, so two files are not mixed up.
    parts = ["jobs", _in_a_filename(department or ""), today.strftime("%Y%m%d")]
    return "-".join(p for p in parts if p) + ".xlsx", out.getvalue(), count


# ---------- electricity bills (27 Dec 2026) ----------


def electricity_bills_xlsx(
    db: Session, viewer: User, *, state: BillState, search: str | None
) -> tuple[str, bytes, int]:
    """Download now: every detail of the bills the viewer may see, one row
    per bill. Audited and committed."""
    where = electricity_repository.conditions(
        viewer, job_service.is_admin(viewer), state=state.value, search=search
    )
    bills = electricity_repository.page(
        db, where, state.value, offset=0, limit=MAX_ROWS + 1
    )
    if len(bills) > MAX_ROWS:
        raise _too_many("electricity bills", MAX_ROWS)
    today = business_today(db)
    users = users_by_id(db, {i for b in bills for i in (b.created_by, b.paid_by)})
    ist = ZoneInfo(BUSINESS_TIMEZONE)
    wb = Workbook(write_only=True)
    ws = wb.create_sheet("Electricity bills")
    _header(
        ws,
        [f.label for f in FIELDS]
        + ["Days left", "Paid", "Paid on", "Paid marked by", "Added by", "Added on"],
    )
    for bill in bills:
        shown = {d.key: d for d in electricity_service.details_of(bill)}
        cells = []
        for f in FIELDS:
            detail = shown.get(f.key)
            value: object = detail.value if detail else None
            if detail and detail.kind == "amount":
                value = float(detail.value)
            elif detail and detail.kind == "date":
                value = date.fromisoformat(detail.value)
            cells.append(_cell(ws, value))
            if detail and detail.kind == "amount":
                cells[-1].number_format = "#,##0.00"
        paid = bill.paid_at is not None
        for value in (
            (bill.due_date - today).days if bill.due_date and not paid else None,
            "Yes" if paid else "No",
            bill.paid_at.astimezone(ist).date() if paid else None,
            users[bill.paid_by].name if bill.paid_by else None,
            users[bill.created_by].name,
            bill.created_at.astimezone(ist).date(),
        ):
            cells.append(_cell(ws, value))
        ws.append(cells)
    labels = {"to_pay": "To pay", "paid": "Paid", "all": "All"}
    _about(
        wb, viewer, [("Electricity bills", len(bills)), ("Shown", labels[state.value])]
    )
    out = io.BytesIO()
    wb.save(out)
    audit_service.record(
        db,
        action="electricity_bills_exported",
        entity_type="export",
        entity_id=None,
        user_id=viewer.id,
        # Not what was searched for: it may be a person's name.
        details={"rows": len(bills), "state": state.value, "search": bool(search)},
    )
    db.commit()
    return (
        f"electricity-bills-{today.strftime('%Y%m%d')}.xlsx",
        out.getvalue(),
        len(bills),
    )
