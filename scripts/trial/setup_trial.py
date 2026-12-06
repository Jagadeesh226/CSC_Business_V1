#!/usr/bin/env python3
"""Load sample data into the staff-trial site (Phase 6.8).

Signs in as an admin and, through the normal API (so every rule, check and
audit entry applies), creates:

- SAMPLE service categories, document types (with the fields OCR reads)
  and services with fees and required documents: placeholders until the
  centre gives its real list;
- two employee accounts with temporary passwords (written to a file only
  you can read, never printed); they must change them at first sign-in;
- about ten FAKE customers with vehicles whose validity dates fall in every
  reminder group (0-7, 8-15, 16-30 days, expired), and a few open jobs.

Running it again adds only what is missing (it never overwrites a date or
an assignment that is already there). It refuses any site that is not this
computer: catalogue entries cannot be deleted, only deactivated. Fake phone numbers start with 0,
so no WhatsApp link can reach a real person; pass --whatsapp-test-number
with your own mobile to try the WhatsApp button on one vehicle.

Usually run through:  bash scripts/trial/trial.sh setup
Standard library only (Python 3.9+).
"""

from __future__ import annotations

import argparse
import datetime as dt
import getpass
import http.cookiejar
import json
import os
import re
import secrets
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request

LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
SAMPLE_NOTE = "SAMPLE for the staff trial: replace with the centre's real list."
FAKE_NOTE = "FAKE customer for the staff trial. Not a real person."

# ---------------------------------------------------------------- sample data

CATEGORIES = [
    ("TRIAL_IDENTITY", "Identity documents (sample)", 10),
    ("TRIAL_VEHICLE", "Vehicle services (sample)", 20),
    ("TRIAL_CERTIFICATES", "Certificates (sample)", 30),
    ("TRIAL_PAYMENTS", "Bill payments (sample)", 40),
]


def _f(key: str, label: str, sensitive: bool = False) -> dict:
    return {"key": key, "label": label, "sensitive": sensitive}


DOCUMENT_TYPES = [
    # code, name, sensitivity, vehicle_role, OCR fields
    ("AADHAAR", "Aadhaar card", "sensitive", None,
     [_f("name", "Name"), _f("date_of_birth", "Date of birth"),
      _f("aadhaar_number", "Aadhaar number", True), _f("address", "Address")]),
    ("PAN", "PAN card", "sensitive", None,
     [_f("name", "Name"), _f("father_name", "Father's name"),
      _f("date_of_birth", "Date of birth"), _f("pan_number", "PAN", True)]),
    ("RC", "Registration certificate (RC)", "sensitive", "registration_certificate",
     [_f("registration_number", "Registration number"), _f("owner_name", "Owner name"),
      _f("chassis_number", "Chassis number", True),
      _f("engine_number", "Engine number", True)]),
    ("DRIVING_LICENCE", "Driving licence", "sensitive", None,
     [_f("name", "Name"), _f("licence_number", "Licence number", True),
      _f("valid_until", "Valid until")]),
    ("INSURANCE_POLICY", "Vehicle insurance policy", "normal", None,
     [_f("policy_number", "Policy number"), _f("valid_until", "Valid until")]),
    ("PUC", "PUC certificate", "normal", None, [_f("valid_until", "Valid until")]),
    ("ADDRESS_PROOF", "Address proof (bill or ration card)", "normal", None,
     [_f("name", "Name"), _f("address", "Address")]),
    ("PHOTO", "Passport-size photo", "normal", None, []),
    ("BILL", "Bill to pay", "normal", None,
     [_f("consumer_number", "Consumer number"), _f("amount", "Amount")]),
]
# Owner decision 2026-12-07: photos are viewed and replaced, never checked.
NO_CHECK = {"PHOTO"}

# code, category, name, fee type, default fee (Rs), needs vehicle,
# [(document code, required)]
SERVICES = [
    ("TRIAL_PAN_NEW", "TRIAL_IDENTITY", "PAN card: new application", "fixed", "150", False,
     [("AADHAAR", True), ("PHOTO", True)]),
    ("TRIAL_PAN_CORRECTION", "TRIAL_IDENTITY", "PAN card: correction", "fixed", "150", False,
     [("PAN", True), ("AADHAAR", True)]),
    ("TRIAL_AADHAAR_HELP", "TRIAL_IDENTITY", "Aadhaar update help (address)", "fixed", "100",
     False, [("AADHAAR", True), ("ADDRESS_PROOF", True)]),
    ("TRIAL_INSURANCE", "TRIAL_VEHICLE", "Vehicle insurance renewal", "variable", None, True,
     [("RC", True), ("INSURANCE_POLICY", False)]),
    ("TRIAL_PUC", "TRIAL_VEHICLE", "PUC renewal help", "fixed", "50", True,
     [("RC", True), ("PUC", False)]),
    ("TRIAL_RC_TRANSFER", "TRIAL_VEHICLE", "RC transfer of ownership", "variable", None, True,
     [("RC", True), ("AADHAAR", True), ("INSURANCE_POLICY", True), ("PUC", True)]),
    ("TRIAL_DL_RENEWAL", "TRIAL_VEHICLE", "Driving licence renewal", "fixed", "200", False,
     [("DRIVING_LICENCE", True), ("AADHAAR", True), ("PHOTO", True)]),
    ("TRIAL_INCOME_CERT", "TRIAL_CERTIFICATES", "Income certificate", "fixed", "100", False,
     [("AADHAAR", True), ("ADDRESS_PROOF", True), ("PHOTO", False)]),
    ("TRIAL_BILL_PAYMENT", "TRIAL_PAYMENTS", "Electricity bill payment", "fixed", "20", False,
     [("BILL", True)]),
]

EMPLOYEES = [
    ("Trial Employee One", "employee1@example.com"),
    ("Trial Employee Two", "employee2@example.com"),
]

# name, phone (starts with 0: no WhatsApp link), vehicle or None.
# Vehicle: registration, category, owner name, chassis, engine,
# {expiry type: days from today}.
CUSTOMERS = [
    ("Asha Naik", "0000000101", ("GA07T1001", "two_wheeler", "Asha Naik",
     "MA1TRIAL000000101", "ENG0000101", {"insurance": 3, "pucc": 45})),
    ("Ravi Kamat", "0000000102", ("GA03T1002", "private_four_wheeler", "Ravi Kamat",
     "MA1TRIAL000000102", "ENG0000102", {"insurance": 12, "pucc": 80})),
    ("Sunita Gaonkar", "0000000103", ("GA08T1003", "two_wheeler", "Sunita Gaonkar",
     "MA1TRIAL000000103", "ENG0000103", {"insurance": 120, "pucc": 25})),
    ("Prakash Desai", "0000000104", ("GA01T1004", "private_four_wheeler", "Prakash Desai",
     "MA1TRIAL000000104", "ENG0000104", {"insurance": -5, "pucc": 10})),
    ("Fatima Shaikh", "0000000105", ("GA05T1005", "commercial", "Fatima Shaikh",
     "MA1TRIAL000000105", "ENG0000105",
     {"insurance": 60, "fitness": 6, "tax": 20, "permit": 200})),
    ("Joseph Fernandes", "0000000106", ("GA02T1006", "two_wheeler", "Joseph Fernandes",
     "MA1TRIAL000000106", "ENG0000106", {"insurance": 200, "pucc": 150})),
    # Vehicle lookup on this one asks for a CAPTCHA (test answer: ABCD).
    ("Meena Parab", "0000000107", ("GA07CAP1007", "private_four_wheeler", "Meena Parab",
     "MA1TRIAL000000107", "ENG0000107", {"insurance": 28})),
    ("Vinod Sawant", "0000000108", None),
    ("Leena Kerkar", "0000000109", None),
    ("Anil Morajkar", "0000000110", None),
]

# customer name, service code, job title, employee index, due in days
JOBS = [
    ("Ravi Kamat", "TRIAL_INSURANCE", "Insurance renewal GA03T1002", 0, 5),
    ("Vinod Sawant", "TRIAL_PAN_NEW", "New PAN card", 1, 7),
    ("Leena Kerkar", "TRIAL_PAN_CORRECTION", "PAN card correction", 0, 10),
    # No vehicle yet: uploading the sample RC adds it (feedback task 10).
    ("Anil Morajkar", "TRIAL_RC_TRANSFER", "RC transfer (new vehicle)", 1, 14),
]


# ---------------------------------------------------------------- API client


class ApiError(Exception):
    def __init__(self, status: int, body: object):
        self.status = status
        self.body = body
        detail = body.get("detail") if isinstance(body, dict) else body
        super().__init__(f"HTTP {status}: {str(detail)[:300]}")


class Api:
    def __init__(self, base_url: str, context: ssl.SSLContext):
        self.base = base_url.rstrip("/")
        self.csrf: str | None = None
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),
            urllib.request.HTTPSHandler(context=context),
        )

    def call(self, method: str, path: str, body: object = None, query: dict | None = None):
        url = self.base + path
        if query:
            url += "?" + urllib.parse.urlencode(query)
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(url, data=data, method=method)
        request.add_header("Accept", "application/json")
        if data is not None:
            request.add_header("Content-Type", "application/json")
        if method != "GET" and self.csrf:
            request.add_header("X-CSRF-Token", self.csrf)
        try:
            with self.opener.open(request, timeout=30) as response:
                raw = response.read()
        except urllib.error.HTTPError as exc:
            raw = exc.read()
            try:
                parsed = json.loads(raw or b"null")
            except ValueError:
                parsed = raw.decode(errors="replace")[:300]
            raise ApiError(exc.code, parsed) from None
        return json.loads(raw) if raw else None

    def get(self, path: str, **query):
        return self.call("GET", path, query={k: v for k, v in query.items() if v is not None})

    def post(self, path: str, body: object = None):
        return self.call("POST", path, body if body is not None else {})

    def login(self, email: str, password: str) -> dict:
        result = self.post("/api/v1/auth/login", {"email": email, "password": password})
        self.csrf = result["csrf_token"]
        return result["user"]


# ---------------------------------------------------------------- steps


def by_code(items: list[dict]) -> dict[str, dict]:
    return {str(item["code"]).upper(): item for item in items}


def ensure_catalogue(api: Api, report: list[str]) -> tuple[dict, dict]:
    categories = by_code(api.get("/api/v1/service-categories"))
    for code, name, order in CATEGORIES:
        if code not in categories:
            categories[code] = api.post("/api/v1/service-categories", {
                "code": code, "name": name, "description": SAMPLE_NOTE, "sort_order": order})
            report.append(f"category  {name}")

    types = by_code(api.get("/api/v1/document-types"))
    for order, (code, name, sensitivity, role, fields) in enumerate(DOCUMENT_TYPES, 1):
        if code not in types:
            types[code] = api.post("/api/v1/document-types", {
                "code": code, "name": name, "description": SAMPLE_NOTE,
                "sensitivity": sensitivity,
                "vehicle_role": role, "ocr_fields": fields, "sort_order": order * 10,
                "needs_verification": code not in NO_CHECK})
            report.append(f"document  {name}")

    services = by_code(api.get("/api/v1/services"))
    for order, (code, cat, name, fee_type, fee, vehicle, docs) in enumerate(SERVICES, 1):
        service = services.get(code)
        if service is None:
            service = api.post("/api/v1/services", {
                "category_id": categories[cat]["id"], "code": code, "name": name,
                "description": SAMPLE_NOTE, "fee_type": fee_type,
                "default_service_fee": fee, "requires_vehicle": vehicle,
                "sort_order": order * 10})
            services[code] = service
            report.append(f"service   {name}")
        path = f"/api/v1/services/{service['id']}/document-requirements"
        have = {r["document_type"]["id"] for r in api.get(path)}
        for doc_order, (doc_code, required) in enumerate(docs, 1):
            type_id = types[doc_code]["id"]
            if type_id not in have:
                api.post(path, {"document_type_id": type_id, "is_required": required,
                                "sort_order": doc_order * 10})
    return services, types


def record_login(logins_file: str, email: str, password: str) -> None:
    """Append one temporary sign-in to a file only the owner can read."""
    fd = os.open(logins_file, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    os.fchmod(fd, 0o600)
    with os.fdopen(fd, "a") as out:
        out.write(f"{email}  {password}   # temporary, set {dt.date.today():%d-%m-%Y}; "
                  "changed at first sign-in\n")


def ensure_employees(api: Api, logins_file: str, report: list[str]) -> list[dict]:
    users = []
    for name, email in EMPLOYEES:
        found = [u for u in api.get("/api/v1/users", search=email, page_size=50)["items"]
                 if u["email"].lower() == email]
        if found:
            users.append(found[0])
            continue
        password = "Trial-" + secrets.token_urlsafe(9)
        users.append(api.post("/api/v1/users", {
            "name": name, "email": email, "role": "employee",
            "temporary_password": password}))
        # Written at once, so a later failure cannot lose this password.
        record_login(logins_file, email, password)
        report.append(f"staff     {name} <{email}> (temporary password in {logins_file})")
    return users


def digits(value: str) -> str:
    return re.sub(r"\D", "", value)


def reg_key(value: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", value.upper())


def find_customer(api: Api, name: str, phone: str) -> dict | None:
    for item in api.get("/api/v1/customers", search=phone, page_size=50)["items"]:
        if item["name"].strip().lower() == name.lower():
            return item
    return None


def find_vehicle(api: Api, registration: str) -> dict | None:
    """Exact registration match, active or not."""
    for active in ("true", "false"):
        items = api.get("/api/v1/vehicles", search=registration, is_active=active,
                        page_size=50)["items"]
        for item in items:
            if reg_key(item["registration_number"]) == reg_key(registration):
                return item
    return None


def assignee_id(vehicle: dict) -> int | None:
    value = vehicle.get("assigned_to")
    return value.get("id") if isinstance(value, dict) else value


def ensure_customers(api: Api, services: dict, employees: list[dict], whatsapp: str | None,
                     today: dt.date, report: list[str]) -> None:
    customer_ids: dict[str, int] = {}
    vehicle_ids: dict[int, int] = {}
    for index, (name, phone, vehicle) in enumerate(CUSTOMERS):
        customer = find_customer(api, name, phone)
        if customer is None:
            customer = api.post("/api/v1/customers", {
                "name": name, "phone": phone, "notes": FAKE_NOTE,
                "email": f"{name.split()[0].lower()}.sample@example.com"})["customer"]
            report.append(f"customer  {name}")
        customer_ids[name] = customer["id"]
        if vehicle is None:
            continue
        registration, category, owner, chassis, engine, expiries = vehicle
        # Employees see a vehicle they are responsible for: share them out.
        responsible = employees[index % len(employees)]
        made = find_vehicle(api, registration)
        if made is None:
            body = {"customer_id": customer["id"], "registration_number": registration,
                    "category": category, "owner_name": owner, "chassis_number": chassis,
                    "engine_number": engine, "assigned_to": responsible["id"]}
            if whatsapp and index == 0:
                body["contact_phone"] = whatsapp
            made = api.post("/api/v1/vehicles", body)
            report.append(f"vehicle   {registration} -> {responsible['name']}")
        elif made["customer"]["id"] != customer["id"]:
            report.append(f"skipped   {registration}: already belongs to another customer")
            continue
        elif assignee_id(made) is None:
            api.call("PATCH", f"/api/v1/vehicles/{made['id']}",
                     {"assigned_to": responsible["id"]})
            report.append(f"vehicle   {registration} now -> {responsible['name']}")
        vehicle_ids[customer["id"]] = made["id"]
        # Only dates not recorded yet: never overwrite a lookup or a staff entry.
        have = {e["expiry_type"] for e in made.get("expiries") or [] if e.get("valid_until")}
        missing = [kind for kind in expiries if kind not in have]
        for kind in missing:
            api.call("PUT", f"/api/v1/vehicles/{made['id']}/expiries/{kind}",
                     {"valid_until": (today + dt.timedelta(days=expiries[kind])).isoformat()})
        if missing:
            report.append(f"          {registration} dates: {', '.join(missing)}")

    for customer_name, service_code, title, who, due in JOBS:
        customer_id = customer_ids[customer_name]
        service = services[service_code]
        employee = employees[who]
        existing = api.get("/api/v1/jobs", customer_id=customer_id,
                           service_id=service["id"])["items"]
        if existing:
            job = existing[0]
            if not job.get("assignees"):
                api.post(f"/api/v1/jobs/{job['id']}/assignments", {"user_id": employee["id"]})
                report.append(f"job       {title} now -> {employee['name']}")
            continue
        body = {"customer_id": customer_id, "service_id": service["id"], "title": title,
                "description": "Sample job for the staff trial.",
                "due_date": (today + dt.timedelta(days=due)).isoformat()}
        if service.get("requires_vehicle") and customer_id in vehicle_ids:
            body["vehicle_id"] = vehicle_ids[customer_id]
        job = api.post("/api/v1/jobs", body)
        api.post(f"/api/v1/jobs/{job['id']}/assignments", {"user_id": employee["id"]})
        report.append(f"job       {title} -> {employee['name']}")


# ---------------------------------------------------------------- main


def parse_args(argv: list[str]) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--base-url", default="https://localhost:8443")
    p.add_argument("--cacert", help="certificate file of the trial site's local HTTPS")
    p.add_argument("--admin-email", help="admin to sign in as (asked if not given)")
    p.add_argument("--logins-file", help="where new staff temporary passwords are written")
    p.add_argument("--catalogue-only", action="store_true",
                   help="only services and document types: no staff, no fake customers")
    p.add_argument("--whatsapp-test-number",
                   help="your own mobile, used as one vehicle's reminder number")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    url = urllib.parse.urlparse(args.base_url)
    if url.scheme != "https" or not url.hostname:
        print("setup: --base-url must be an https:// address", file=sys.stderr)
        return 2
    # Sample data can never be deleted from a site (only deactivated), so
    # this script works only on a trial site on this computer.
    if url.hostname not in LOCAL_HOSTS:
        print("setup: refusing a site that is not this computer "
              "(sample and fake data must never reach a real server)", file=sys.stderr)
        return 2
    if not args.catalogue_only and not args.logins_file:
        print("setup: --logins-file is needed to record the staff passwords",
              file=sys.stderr)
        return 2
    if args.whatsapp_test_number and not re.fullmatch(
            r"(91)?[6-9]\d{9}", digits(args.whatsapp_test_number)):
        print("setup: --whatsapp-test-number must be an Indian mobile number",
              file=sys.stderr)
        return 2

    context = ssl.create_default_context(cafile=args.cacert)
    api = Api(args.base_url, context)
    email = args.admin_email or input("Admin email: ").strip()
    password = os.environ.get("TRIAL_ADMIN_PASSWORD") or getpass.getpass("Admin password: ")
    try:
        user = api.login(email, password)
        if user.get("role") != "admin":
            print("setup: this account is not an admin", file=sys.stderr)
            return 2
        report: list[str] = []
        services, _ = ensure_catalogue(api, report)
        if not args.catalogue_only:
            employees = ensure_employees(api, args.logins_file, report)
            ensure_customers(api, services, employees, args.whatsapp_test_number,
                             dt.date.today(), report)
        api.post("/api/v1/auth/logout")
    except ApiError as exc:
        print(f"setup: the site refused a step: {exc}", file=sys.stderr)
        print("Fix the cause and run setup again: what is already there is kept.",
              file=sys.stderr)
        return 1
    except (urllib.error.URLError, OSError) as exc:
        print(f"setup: cannot reach {args.base_url}: {exc}", file=sys.stderr)
        return 1

    if report:
        print("Added:")
        for line in report:
            print("  " + line)
    else:
        print("Nothing to add: the sample data is already there.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
