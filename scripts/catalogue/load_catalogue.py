"""Load the departments and services from a catalogue JSON through the API.

Safe to run more than once. Each department and service is found by its code,
then by one of its "match" names (so an existing one is renamed and moved, and
old jobs keep their history), and created only when neither is found. Nothing
is deleted. Sample (TRIAL_) items and RTO-panel items are never taken over by
name. Only changed fields are written, so a second run changes nothing. A logo
is uploaded when the item has none, or when a "replace_logo" item is renamed.
A service's "types" (what an employee chooses from on a new job, with
"per_person" for a fee charged for each person and "options" for the choices
inside a type) are written when the catalogue lists them; types of other
services are left alone.

Documents: the papers the app reads by itself ("main_document_types", with the
fields it reads) and the plain ones ("document_types") are created by their
code where a site does not have them. Each service's "documents" become its document requirements: a missing
one is added, an inactive one is switched back on, and "required" / "note" are
updated when they differ. Requirements on the site that the catalogue does not
list are never removed; they are reported as extras.

RTO panels (Vehicles tab): a panel or service is created, with its logo, only
when the site has none with its code or name, so an empty live site gets them
too. One that is there keeps its name, fee and logo and only gets its
requirements.

Usage (from backend/, so httpx is available):

A live site (asks for the admin's email and password; see docs/deploy/README.md):
  uv run python ../scripts/catalogue/load_catalogue.py \
      --site https://crm.example.in --logos ~/csc-crm-trial/logos

The trial site:
  uv run python ../scripts/catalogue/load_catalogue.py \
      --site https://localhost:8443 --logos ~/csc-crm-trial/logos \
      --login-file ~/csc-crm-trial/admin-login.txt [--insecure] [--dry-run]

The login file's second line is "email password". Without --login-file the
script asks for the admin email and password. Credentials are never printed.
"""

import argparse
import getpass
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def fee_text(entry: dict) -> str:
    note = entry.get("note") or ""
    if entry.get("fee") is None:
        return note or "Fee varies"
    return f"₹{entry['fee']:g} {note}".strip()


def norm(text: str) -> str:
    return " ".join(text.lower().split())


class Api:
    def __init__(self, site: str, insecure: bool, dry_run: bool) -> None:
        import httpx  # here, so the tests run with the standard library only

        self.client = httpx.Client(base_url=site, verify=not insecure, timeout=30)
        self.dry_run = dry_run

    def login(self, email: str, password: str) -> None:
        r = self.client.post(
            "/api/v1/auth/login", json={"email": email, "password": password}
        )
        if r.status_code != 200:
            sys.exit(f"Login failed ({r.status_code}).")

    def _headers(self) -> dict:
        return {"X-CSRF-Token": self.client.cookies.get("csc_csrf") or ""}

    def get_all(self, path: str) -> list:
        r = self.client.get(path, params={"page_size": 500, "include_inactive": "true"})
        r.raise_for_status()
        body = r.json()
        return body["items"] if isinstance(body, dict) else body

    def write(self, method: str, path: str, **kw):
        if self.dry_run:
            print(f"  (dry run) {method} {path}")
            return {"id": 0, "logo_version": None}
        r = self.client.request(method, path, headers=self._headers(), **kw)
        if r.status_code >= 400:
            sys.exit(f"{method} {path} failed ({r.status_code}): {r.text[:300]}")
        return r.json() if r.content else {}


def reusable(item: dict) -> bool:
    """Sample (TRIAL_) items and anything on the RTO panels are never taken over by name."""
    tab = item.get("tab") or (item.get("category") or {}).get("tab")
    return not str(item.get("code", "")).startswith("TRIAL_") and tab not in (
        "rto_vahan",
        "rto_sarthi",
    )


def find(items: list, entry: dict) -> dict | None:
    for item in items:
        if item.get("code") == entry["code"]:
            return item
    names = {norm(n) for n in [*entry.get("match", []), entry["name"]]}
    for item in items:
        if norm(item["name"]) in names and reusable(item):
            return item
    return None


def clear_name(api: "Api", items: list, path: str, name: str) -> None:
    """Rename a switched-off sample item that holds a name we need (names are unique)."""
    for item in items:
        if norm(item["name"]) == norm(name) and not reusable(item):
            if item.get("is_active"):
                sys.exit(
                    f"{name!r} is already used by {item['code']}; rename it first."
                )
            new = f"{item['name']} (old sample {item['id']})"
            print(f"  renaming old sample {item['name']!r} -> {new!r}")
            api.write("PATCH", f"{path}/{item['id']}", json={"name": new})
            item["name"] = new


def service_body(svc: dict, category_id: int, order: int) -> dict:
    """What the catalogue says about one service, as the API takes it."""
    body = {
        "category_id": category_id,
        "name": svc["name"],
        "description": fee_text(svc),
        "fee_type": "variable" if svc.get("fee") is None else "fixed",
        "default_service_fee": svc.get("fee"),
        "requires_vehicle": bool(svc.get("requires_vehicle", False)),
        "sort_order": order * 10,
    }
    if "types" in svc:
        body["types"] = svc["types"]
    return body


def changed(found: dict, body: dict) -> dict:
    """Only the fields that differ, so a second run writes nothing."""
    out = {}
    for key, value in body.items():
        have = found.get(key)
        if key == "category_id":
            have = found.get("category_id", (found.get("category") or {}).get("id"))
        same_fee = (
            key == "default_service_fee"
            and None not in (have, value)
            and float(have) == float(value)
        )
        if same_fee:
            continue
        if have != value:
            out[key] = value
    return out


def upload_logo(api: Api, path: str, logos: Path, rel: str) -> None:
    file = logos / rel
    if not file.is_file():
        print(f"  ! logo missing: {file}")
        return
    kind = "image/png" if file.suffix.lower() == ".png" else "image/jpeg"
    api.write("PUT", path, files={"file": (file.name, file.read_bytes(), kind)})


DEFAULT_TYPES = {
    "sensitivity": "normal",
    "needs_verification": True,
}


def ensure_document_types(api: "Api", catalogue: dict) -> dict:
    """Code -> document type; creates the catalogue's new types that are missing."""
    types = {t["code"]: t for t in api.get_all("/api/v1/document-types")}
    main_codes = {e["code"] for e in catalogue.get("main_document_types", [])}
    empty_site = bool(main_codes) and not main_codes & set(types)
    # The main papers bring their own place in the list; the others follow.
    entries = [(e["sort_order"], e) for e in catalogue.get("main_document_types", [])]
    entries += [
        (500 + order * 10, e)
        for order, e in enumerate(catalogue.get("document_types", []), start=1)
    ]
    for sort_order, entry in entries:
        found = types.get(entry["code"])
        if found:
            if not found.get("is_active", True):
                print(f"Document type {entry['code']} switched back on")
                api.write(
                    "PATCH",
                    f"/api/v1/document-types/{found['id']}",
                    json={"is_active": True},
                )
                found["is_active"] = True
            continue
        print(f"Document type {entry['code']} {entry['name']!r} (new)")
        body = {
            **DEFAULT_TYPES,
            **{k: v for k, v in entry.items() if k != "code"},
            "code": entry["code"],
            "sort_order": sort_order,
        }
        created = api.write("POST", "/api/v1/document-types", json=body)
        types[entry["code"]] = {**body, "id": created.get("id", 0), "is_active": True}
    if empty_site:
        # The two that every new site is born with come first there; in the
        # lists they belong after the main papers.
        for code, sort_order in catalogue.get("built_in_types_order", {}).items():
            if code in types and types[code].get("sort_order") != sort_order:
                print(f"Document type {code} moved after the main ones")
                api.write(
                    "PATCH",
                    f"/api/v1/document-types/{types[code]['id']}",
                    json={"sort_order": sort_order},
                )
    return types


def sync_requirements(
    api: "Api", service_id: int, docs: list, types: dict, label: str
) -> None:
    """Add missing requirements and update changed ones; never remove any."""
    path = f"/api/v1/services/{service_id}/document-requirements"
    have = {}
    if service_id:  # 0: created in a dry run, so it has none yet
        for req in api.get_all(path):
            have[req["document_type"]["code"]] = req
    wanted = set()
    for order, doc in enumerate(docs, start=1):
        code = doc["code"]
        wanted.add(code)
        doc_type = types.get(code)
        if doc_type is None:
            print(f"    ! {label}: no document type {code} on the site; skipped")
            continue
        body = {
            "is_required": bool(doc.get("required", True)),
            "allow_multiple": bool(doc.get("multiple", False)),
            "description": doc.get("note"),
        }
        kind = "required" if body["is_required"] else "optional"
        found = have.get(code)
        if found is None:
            print(f"    + {code} ({kind})")
            api.write(
                "POST",
                path,
                json={
                    **body,
                    "document_type_id": doc_type["id"],
                    "sort_order": order * 10,
                },
            )
            continue
        # Never turn "multiple" off or clear a note someone wrote on the site.
        if not body["allow_multiple"]:
            body.pop("allow_multiple")
        if body["description"] is None:
            body.pop("description")
        diff = {k: v for k, v in body.items() if found.get(k) != v}
        if not found.get("is_active", True):
            diff["is_active"] = True
        if diff:
            print(f"    ~ {code}: {', '.join(sorted(diff))}")
            api.write("PATCH", f"{path}/{found['id']}", json=diff)
    for code, req in have.items():
        if code not in wanted and req.get("is_active", True):
            print(f"    ? {label}: extra requirement {code} kept (not in catalogue)")


def ensure_rto(
    api: "Api", catalogue: dict, categories: list, services: list, logos: Path
) -> None:
    """Create the RTO panels and services a site does not have (an empty one).

    Never changes one that is there. New services are added to ``services``,
    so sync_rto gives them their documents like the others.
    """
    panels = {}
    for entry in catalogue.get("rto_departments", []):
        in_tab = [c for c in categories if c.get("tab") == entry["tab"]]
        found = next((c for c in in_tab if c["code"] == entry["code"]), None)
        if found is None:
            names = [c for c in in_tab if norm(c["name"]) == norm(entry["name"])]
            found = names[0] if names else None
        if found is None:
            print(f"RTO panel {entry['name']!r} (new)")
            body = {k: entry[k] for k in ("code", "name", "description", "tab")}
            found = api.write(
                "POST",
                "/api/v1/service-categories",
                json={**body, "sort_order": entry["sort_order"]},
            )
            upload_logo(
                api,
                f"/api/v1/service-categories/{found['id']}/logo",
                logos,
                entry["logo"],
            )
        panels[entry["tab"]] = found["id"]

    for entry in catalogue.get("rto_services", []):
        names = {norm(n) for n in [entry["name"], *entry.get("match", [])]}
        if any(
            s["code"] == entry["code"]
            or (
                (s.get("category") or {}).get("tab") == entry["tab"]
                and norm(s["name"]) in names
            )
            for s in services
        ):
            continue
        print(f"RTO {entry['tab']} {entry['name']!r} (new)")
        created = api.write(
            "POST",
            "/api/v1/services",
            json={
                "category_id": panels[entry["tab"]],
                "code": entry["code"],
                "name": entry["name"],
                "description": entry["description"],
                "fee_type": "variable",
                "default_service_fee": None,
                "requires_vehicle": bool(entry.get("requires_vehicle", False)),
                "sort_order": entry["sort_order"],
            },
        )
        upload_logo(api, f"/api/v1/services/{created['id']}/logo", logos, entry["logo"])
        services.append(
            {
                "id": created["id"],
                "code": entry["code"],
                "name": entry["name"],
                "category": {"tab": entry["tab"]},
            }
        )


def sync_rto(api: "Api", catalogue: dict, services: list, types: dict) -> None:
    for entry in catalogue.get("rto_services", []):
        in_tab = [
            s for s in services if (s.get("category") or {}).get("tab") == entry["tab"]
        ]
        names = {norm(n) for n in [entry["name"], *entry.get("match", [])]}
        hits = [s for s in in_tab if entry.get("code") and s["code"] == entry["code"]]
        if not hits:
            hits = [s for s in in_tab if norm(s["name"]) in names]
        if len(hits) != 1:
            why = "not found" if not hits else f"{len(hits)} matches"
            print(f"RTO {entry['tab']} {entry['name']!r}: {why}; skipped")
            continue
        svc = hits[0]
        print(f"RTO {entry['tab']} {svc['name']!r} ({svc['code']})")
        sync_requirements(api, svc["id"], entry["documents"], types, svc["name"])


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--site", required=True)
    p.add_argument("--catalogue", default=str(HERE / "srs_catalogue.json"))
    p.add_argument("--logos", required=True)
    p.add_argument("--login-file")
    p.add_argument(
        "--insecure",
        action="store_true",
        help="accept a self-signed certificate (trial only)",
    )
    p.add_argument("--dry-run", action="store_true")
    a = p.parse_args()

    if a.login_file:
        line = Path(a.login_file).expanduser().read_text().splitlines()[1].split()
        email, password = line[0], line[1]
    else:
        email, password = input("Admin email: "), getpass.getpass("Password: ")
    logos = Path(a.logos).expanduser()
    catalogue = json.loads(Path(a.catalogue).read_text())

    api = Api(a.site, a.insecure, a.dry_run)
    api.login(email, password)
    categories = api.get_all("/api/v1/service-categories")
    services = api.get_all("/api/v1/services")
    types = ensure_document_types(api, catalogue)

    for cat in catalogue["categories"]:
        body = {
            "name": cat["name"],
            "description": cat["description"],
            "tab": cat["tab"],
            "sort_order": cat["sort_order"],
        }
        found = find(categories, cat)
        if found:
            diff = changed(found, {**body, "is_active": True})
            print(
                f"Department {found['name']!r} -> {cat['name']!r}"
                + ("" if diff else " (no change)")
            )
            if diff:
                api.write(
                    "PATCH", f"/api/v1/service-categories/{found['id']}", json=diff
                )
            renamed = norm(found["name"]) != norm(cat["name"])
            cat_id, had_logo = (
                found["id"],
                found.get("logo_version") is not None
                and not (renamed and cat.get("replace_logo")),
            )
        else:
            clear_name(api, categories, "/api/v1/service-categories", cat["name"])
            print(f"Department {cat['name']!r} (new)")
            created = api.write(
                "POST", "/api/v1/service-categories", json={**body, "code": cat["code"]}
            )
            cat_id, had_logo = created["id"], False
        if cat.get("logo") and not had_logo:
            upload_logo(
                api, f"/api/v1/service-categories/{cat_id}/logo", logos, cat["logo"]
            )

        for order, svc in enumerate(cat["services"], start=1):
            body = service_body(svc, cat_id, order)
            found = find(services, svc)
            if found:
                diff = changed(found, {**body, "is_active": True})
                print(
                    f"  service {found['name']!r} -> {svc['name']!r}"
                    + ("" if diff else " (no change)")
                )
                if diff:
                    api.write("PATCH", f"/api/v1/services/{found['id']}", json=diff)
                renamed = norm(found["name"]) != norm(svc["name"])
                svc_id = found["id"]
                had_logo = found.get("logo_version") is not None and not (
                    renamed and svc.get("replace_logo")
                )
            else:
                clear_name(api, services, "/api/v1/services", svc["name"])
                print(f"  service {svc['name']!r} (new)")
                created = api.write(
                    "POST", "/api/v1/services", json={**body, "code": svc["code"]}
                )
                svc_id, had_logo = created["id"], False
            if svc.get("logo") and not had_logo:
                upload_logo(api, f"/api/v1/services/{svc_id}/logo", logos, svc["logo"])
            if "documents" in svc:
                sync_requirements(api, svc_id, svc["documents"], types, svc["name"])
    ensure_rto(api, catalogue, categories, services, logos)
    sync_rto(api, catalogue, services, types)
    print("Done.")


if __name__ == "__main__":
    main()
