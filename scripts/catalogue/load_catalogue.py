"""Load the departments and services from a catalogue JSON through the API.

Safe to run more than once. Each department and service is found by its code,
then by one of its "match" names (so an existing one is renamed and moved, and
old jobs keep their history), and created only when neither is found. Nothing
is deleted. A logo is uploaded only when the item has none, or when the entry
says "replace_logo".

Usage (from backend/, so httpx is available):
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

import httpx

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
        self.client = httpx.Client(base_url=site, verify=not insecure, timeout=30)
        self.dry_run = dry_run

    def login(self, email: str, password: str) -> None:
        r = self.client.post("/api/v1/auth/login", json={"email": email, "password": password})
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


def find(items: list, entry: dict) -> dict | None:
    for item in items:
        if item.get("code") == entry["code"]:
            return item
    names = {norm(n) for n in [*entry.get("match", []), entry["name"]]}
    for item in items:
        if norm(item["name"]) in names:
            return item
    return None


def upload_logo(api: Api, path: str, logos: Path, rel: str) -> None:
    file = logos / rel
    if not file.is_file():
        print(f"  ! logo missing: {file}")
        return
    kind = "image/png" if file.suffix.lower() == ".png" else "image/jpeg"
    api.write("PUT", path, files={"file": (file.name, file.read_bytes(), kind)})


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--site", required=True)
    p.add_argument("--catalogue", default=str(HERE / "srs_catalogue.json"))
    p.add_argument("--logos", required=True)
    p.add_argument("--login-file")
    p.add_argument("--insecure", action="store_true", help="accept a self-signed certificate (trial only)")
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

    for cat in catalogue["categories"]:
        body = {"name": cat["name"], "description": cat["description"], "tab": cat["tab"], "sort_order": cat["sort_order"]}
        found = find(categories, cat)
        if found:
            print(f"Department {found['name']!r} -> {cat['name']!r}")
            api.write("PATCH", f"/api/v1/service-categories/{found['id']}", json={**body, "is_active": True})
            cat_id, had_logo = found["id"], found.get("logo_version") is not None
        else:
            print(f"Department {cat['name']!r} (new)")
            created = api.write("POST", "/api/v1/service-categories", json={**body, "code": cat["code"]})
            cat_id, had_logo = created["id"], False
        if cat.get("logo") and (not had_logo or cat.get("replace_logo")):
            upload_logo(api, f"/api/v1/service-categories/{cat_id}/logo", logos, cat["logo"])

        for order, svc in enumerate(cat["services"], start=1):
            body = {
                "category_id": cat_id,
                "name": svc["name"],
                "description": fee_text(svc),
                "fee_type": "variable" if svc.get("fee") is None else "fixed",
                "default_service_fee": svc.get("fee"),
                "requires_vehicle": bool(svc.get("requires_vehicle", False)),
                "sort_order": order * 10,
            }
            found = find(services, svc)
            if found:
                print(f"  service {found['name']!r} -> {svc['name']!r}")
                api.write("PATCH", f"/api/v1/services/{found['id']}", json={**body, "is_active": True})
                svc_id, had_logo = found["id"], found.get("logo_version") is not None
            else:
                print(f"  service {svc['name']!r} (new)")
                created = api.write("POST", "/api/v1/services", json={**body, "code": svc["code"]})
                svc_id, had_logo = created["id"], False
            if svc.get("logo") and (not had_logo or svc.get("replace_logo")):
                upload_logo(api, f"/api/v1/services/{svc_id}/logo", logos, svc["logo"])
    print("Done.")


if __name__ == "__main__":
    main()
