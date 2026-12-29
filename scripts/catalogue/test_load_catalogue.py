"""Tests for the catalogue loader's document requirements. Standard library only.

    python3 -m unittest discover -s scripts/catalogue -p 'test_*.py'

No network: the API is replaced by a small in-memory fake.
"""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import load_catalogue as lc

CATALOGUE = json.loads((HERE / "srs_catalogue.json").read_text())
# Document types already on the trial site (created by scripts/trial).
EXISTING = [
    "AADHAAR",
    "PAN",
    "RC",
    "DRIVING_LICENCE",
    "ADDRESS_PROOF",
    "PHOTO",
    "BILL",
    "VEHICLE_STATUS_SCREENSHOT",
    "OTHER_DOCUMENT",
    "INSURANCE_POLICY",
    "PUC",
]


class FakeApi:
    """Keeps document types, services and requirements in memory."""

    def __init__(self, services=None, types=EXISTING, dry_run=False):
        self.dry_run = dry_run
        self.calls: list[tuple] = []
        self._next = 1000
        self.types = [
            {"id": self._id(), "code": c, "name": c, "is_active": True} for c in types
        ]
        self.services = services or []
        self.reqs: dict[int, list] = {s["id"]: [] for s in self.services}

    def _id(self) -> int:
        self._next += 1
        return self._next

    def get_all(self, path: str) -> list:
        if path == "/api/v1/document-types":
            return [dict(t) for t in self.types]
        sid = int(path.split("/")[4])
        return [dict(r) for r in self.reqs[sid]]

    def write(self, method: str, path: str, **kw):
        self.calls.append((method, path, kw.get("json")))
        if self.dry_run:
            return {"id": 0}
        body = kw["json"]
        if path == "/api/v1/document-types" and method == "POST":
            t = {**body, "id": self._id(), "is_active": True}
            self.types.append(t)
            return t
        if path.startswith("/api/v1/document-types/"):
            t = next(t for t in self.types if t["id"] == int(path.rsplit("/", 1)[1]))
            t.update(body)
            return t
        sid = int(path.split("/")[4])
        if method == "POST":
            t = next(t for t in self.types if t["id"] == body["document_type_id"])
            r = {
                "id": self._id(),
                "document_type": {"id": t["id"], "code": t["code"]},
                "is_active": True,
                **{k: v for k, v in body.items() if k != "document_type_id"},
            }
            self.reqs[sid].append(r)
            return r
        r = next(r for r in self.reqs[sid] if r["id"] == int(path.rsplit("/", 1)[1]))
        r.update(body)
        return r


class EmptySite(FakeApi):
    """A new live site: no departments, services or main document types."""

    # The migrations create these two on every site.
    BUILT_IN = ("VEHICLE_STATUS_SCREENSHOT", "OTHER_DOCUMENT")

    def __init__(self, dry_run=False):
        super().__init__([], types=self.BUILT_IN, dry_run=dry_run)
        self.categories: list[dict] = []
        self.logos: list[str] = []

    def write(self, method: str, path: str, **kw):
        if path.endswith("/logo"):
            self.calls.append((method, path, None))
            self.logos.append(path)
            return {}
        if self.dry_run or path.split("/")[3] not in ("service-categories", "services"):
            return super().write(method, path, **kw)
        if path.endswith("/document-requirements") or method != "POST":
            return super().write(method, path, **kw)
        self.calls.append((method, path, kw["json"]))
        item = {**kw["json"], "id": self._id(), "is_active": True}
        if path == "/api/v1/service-categories":
            self.categories.append(item)
        else:
            tab = next(
                c["tab"] for c in self.categories if c["id"] == item["category_id"]
            )
            self.services.append({**item, "category": {"tab": tab}})
            self.reqs[item["id"]] = []
        return item


def quiet(fn, *args):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        fn(*args)
    return out.getvalue()


def run_all(api: FakeApi) -> str:
    """What main() does for documents, without HTTP."""

    def go():
        types = lc.ensure_document_types(api, CATALOGUE)
        by_code = {s["code"]: s for s in api.services}
        for cat in CATALOGUE["categories"]:
            for svc in cat["services"]:
                lc.sync_requirements(
                    api,
                    by_code[svc["code"]]["id"],
                    svc["documents"],
                    types,
                    svc["name"],
                )
        lc.sync_rto(api, CATALOGUE, api.services, types)

    return quiet(go)


def site_services() -> list:
    out, n = [], 1
    for cat in CATALOGUE["categories"]:
        for svc in cat["services"]:
            out.append(
                {
                    "id": n,
                    "code": svc["code"],
                    "name": svc["name"],
                    "category": {"tab": cat["tab"]},
                }
            )
            n += 1
    for e in CATALOGUE["rto_services"]:
        out.append(
            {
                "id": n,
                "code": f"RTO_{n}",
                "name": e["name"],
                "category": {"tab": e["tab"]},
            }
        )
        n += 1
    return out


def run_rto(api: EmptySite, logos: Path) -> str:
    """What main() does for the document types and the RTO panels."""

    def go():
        types = lc.ensure_document_types(api, CATALOGUE)
        services = [dict(s) for s in api.services]
        lc.ensure_rto(api, CATALOGUE, api.categories, services, logos)
        lc.sync_rto(api, CATALOGUE, services, types)

    return quiet(go)


class CatalogueData(unittest.TestCase):
    def test_an_empty_site_gets_every_document_type_the_services_ask_for(self):
        made = [
            t["code"]
            for t in CATALOGUE["main_document_types"] + CATALOGUE["document_types"]
        ]
        self.assertEqual(len(made), len(set(made)))
        known = set(made) | set(EmptySite.BUILT_IN)
        entries = [s for c in CATALOGUE["categories"] for s in c["services"]]
        for e in entries + CATALOGUE["rto_services"]:
            for d in e["documents"]:
                self.assertIn(d["code"], known, e["name"])

    def test_numbers_on_cards_are_marked_sensitive(self):
        main = {t["code"]: t for t in CATALOGUE["main_document_types"]}
        hidden = {
            (code, f["key"])
            for code, t in main.items()
            for f in t["ocr_fields"]
            if f["sensitive"]
        }
        self.assertEqual(
            hidden,
            {
                ("AADHAAR", "aadhaar_number"),
                ("PAN", "pan_number"),
                ("RC", "chassis_number"),
                ("RC", "engine_number"),
                ("DRIVING_LICENCE", "licence_number"),
            },
        )
        # Owner decision 7 Dec 2026: only the photo is never checked.
        unchecked = [c for c, t in main.items() if not t["needs_verification"]]
        self.assertEqual(unchecked, ["PHOTO"])

    def test_each_paper_asks_for_its_expiry_date_once(self):
        for t in CATALOGUE["main_document_types"]:
            dates = [f["key"] for f in t["ocr_fields"] if f["key"].endswith("valid_until")]
            self.assertLessEqual(len(dates), 1, t["code"])

    def test_rto_codes_and_names_are_used_once(self):
        services = [s for c in CATALOGUE["categories"] for s in c["services"]]
        services += CATALOGUE["rto_services"]
        for key in ("code", "name"):
            values = [lc.norm(s[key]) for s in services]
            self.assertEqual(len(values), len(set(values)), key)

    def test_every_document_code_is_known(self):
        known = set(EXISTING) | {t["code"] for t in CATALOGUE["document_types"]}
        entries = [s for c in CATALOGUE["categories"] for s in c["services"]]
        entries += CATALOGUE["rto_services"]
        for e in entries:
            self.assertIn("documents", e, e["name"])
            codes = [d["code"] for d in e["documents"]]
            self.assertEqual(len(codes), len(set(codes)), e["name"])
            self.assertLessEqual(len(codes), 6, e["name"])
            for code in codes:
                self.assertIn(code, known, f"{e['name']}: {code}")

    def test_new_types_have_no_ocr_and_valid_codes(self):
        for t in CATALOGUE["document_types"]:
            self.assertRegex(t["code"], r"^[A-Z0-9_-]{2,50}$")
            self.assertNotIn(t["code"], EXISTING)
            self.assertNotIn("ocr_fields", t)
            self.assertIn(t["sensitivity"], ("normal", "sensitive"))

    def test_tenant_verification_comes_in_four_types(self):
        services = [s for c in CATALOGUE["categories"] for s in c["services"]]
        typed = {s["code"]: s["types"] for s in services if "types" in s}
        self.assertEqual(list(typed), ["POLICE_TENANT"])
        self.assertEqual(
            [t["name"] for t in typed["POLICE_TENANT"]],
            ["Individual", "Family", "Group of Individuals", "Company or Business"],
        )
        for t in typed["POLICE_TENANT"]:
            # Every key, as the site returns them, so a second run writes nothing.
            self.assertEqual(set(t), {"name", "note", "per_person", "options"})

    def test_tenant_verification_is_charged_for_each_person(self):
        services = [s for c in CATALOGUE["categories"] for s in c["services"]]
        tenant = next(s for s in services if s["code"] == "POLICE_TENANT")
        self.assertEqual(tenant["fee"], 150)
        self.assertEqual(
            {t["name"]: t["per_person"] for t in tenant["types"]},
            {
                "Individual": False,
                "Family": True,
                "Group of Individuals": True,
                "Company or Business": True,
            },
        )
        self.assertEqual(
            {t["name"]: t["options"] for t in tenant["types"] if t["options"]},
            {
                "Company or Business": [
                    "Commercial Use",
                    "Resident/Staff Accommodation",
                    "Rotating Staff/Guesthouse",
                ]
            },
        )


class Loader(unittest.TestCase):
    def test_types_are_written_once_and_others_left_alone(self):
        tenant = next(
            s
            for c in CATALOGUE["categories"]
            for s in c["services"]
            if s["code"] == "POLICE_TENANT"
        )
        body = lc.service_body(tenant, 7, 1)
        on_site = {**body, "category": {"id": 7}, "types": []}
        self.assertEqual(lc.changed(on_site, body), {"types": tenant["types"]})
        self.assertEqual(lc.changed({**on_site, "types": tenant["types"]}, body), {})
        plain = lc.service_body({"name": "PCC", "fee": 200}, 7, 2)
        self.assertNotIn("types", plain)

    def test_fresh_site_then_second_run_writes_nothing(self):
        api = FakeApi(site_services())
        run_all(api)
        new_types = [c for c in api.calls if c[1] == "/api/v1/document-types"]
        self.assertEqual(len(new_types), len(CATALOGUE["document_types"]))
        for _, _, body in new_types:
            self.assertNotIn("ocr_fields", body)
        rto = {s["name"]: s["id"] for s in api.services if s["code"].startswith("RTO_")}
        dl = [r["document_type"]["code"] for r in api.reqs[rto["DL"]]]
        self.assertEqual(dl[:2], ["LEARNER_LICENCE", "AADHAAR"])
        api.calls.clear()
        out = run_all(api)
        self.assertEqual(api.calls, [], out)

    def test_changes_are_patched_and_extras_kept(self):
        services = site_services()
        api = FakeApi(services)
        pan = next(s for s in services if s["code"] == "IT_NEW_PAN")
        aadhaar = next(t for t in api.types if t["code"] == "AADHAAR")
        bill = next(t for t in api.types if t["code"] == "BILL")
        api.reqs[pan["id"]] = [
            {
                "id": 1,
                "document_type": {"id": aadhaar["id"], "code": "AADHAAR"},
                "is_required": False,
                "allow_multiple": True,
                "is_active": False,
                "description": "kept",
            },
            {
                "id": 2,
                "document_type": {"id": bill["id"], "code": "BILL"},
                "is_required": True,
                "allow_multiple": False,
                "is_active": True,
                "description": None,
            },
        ]
        out = run_all(api)
        patch = [
            c
            for c in api.calls
            if c[0] == "PATCH" and "/document-requirements/1" in c[1]
        ]
        self.assertEqual(patch[0][2], {"is_required": True, "is_active": True})
        self.assertFalse(any(c[0] == "DELETE" for c in api.calls))
        self.assertFalse(any("/document-requirements/2" in c[1] for c in api.calls))
        self.assertIn("extra requirement BILL kept", out)

    def test_rto_found_only_in_its_panel(self):
        services = [
            {"id": 1, "code": "X1", "name": "PUC", "category": {"tab": "departments"}},
            {
                "id": 2,
                "code": "X2",
                "name": "Dup RC",
                "category": {"tab": "rto_sarthi"},
            },
        ]
        api = FakeApi(services)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            types = lc.ensure_document_types(api, CATALOGUE)
            lc.sync_rto(api, CATALOGUE, services, types)
        self.assertEqual(api.reqs[1], [])
        self.assertEqual(len(api.reqs[2]), 5)
        self.assertIn("'PUC': not found; skipped", out.getvalue())

    def test_empty_site_gets_the_rto_panels_then_second_run_writes_nothing(self):
        with tempfile.TemporaryDirectory() as folder:
            logos = Path(folder)
            wanted = CATALOGUE["rto_departments"] + CATALOGUE["rto_services"]
            for e in wanted:
                file = logos / e["logo"]
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_bytes(b"png")
            api = EmptySite()
            run_rto(api, logos)
            self.assertEqual(
                {c["tab"]: c["code"] for c in api.categories},
                {"rto_vahan": "RTO_VAHAN", "rto_sarthi": "RTO_SARTHI"},
            )
            self.assertEqual(len(api.services), 12)
            self.assertEqual(len(api.logos), 14)
            # A fee is never guessed, and only the Vahan ones need a vehicle.
            for s in api.services:
                self.assertEqual(
                    (s["fee_type"], s["default_service_fee"]), ("variable", None)
                )
                self.assertEqual(
                    s["requires_vehicle"], s["category"]["tab"] == "rto_vahan"
                )
                self.assertTrue(api.reqs[s["id"]], s["name"])
            rc = next(t for t in api.types if t["code"] == "RC")
            self.assertEqual(rc["vehicle_role"], "registration_certificate")
            self.assertEqual(rc["sort_order"], 30)
            # The built-in ones move behind the main papers.
            order = {t["code"]: t["sort_order"] for t in api.types}
            self.assertEqual(order["OTHER_DOCUMENT"], 92)
            self.assertLess(order["BILL"], order["VEHICLE_STATUS_SCREENSHOT"])

            api.calls.clear()
            out = run_rto(api, logos)
            self.assertEqual(api.calls, [], out)

    def test_an_rto_service_the_admin_changed_is_left_alone(self):
        with tempfile.TemporaryDirectory() as folder:
            api = EmptySite()
            run_rto(api, Path(folder))
            dl = next(s for s in api.services if s["code"] == "RTO_SARTHI_1")
            dl.update(name="New licence", default_service_fee=500, is_active=False)
            puc = next(s for s in api.services if s["code"] == "RTO_VAHAN_5")
            puc["code"] = "OWN_CODE"  # made by hand, with the same name
            api.calls.clear()
            run_rto(api, Path(folder))
            self.assertEqual(api.calls, [])

    def test_dry_run_on_an_empty_site_writes_nothing(self):
        api = EmptySite(dry_run=True)
        out = run_rto(api, Path("/nowhere"))
        self.assertEqual((api.categories, api.services), ([], []))
        self.assertIn("RTO panel 'RTO Vahan' (new)", out)

    def test_dry_run_writes_nothing_and_handles_new_ids(self):
        api = FakeApi(site_services(), dry_run=True)
        out = run_all(api)
        self.assertTrue(api.calls)
        self.assertEqual(api.reqs[1], [])
        self.assertIn("(new)", out)
        quiet(lc.sync_requirements, api, 0, [{"code": "PAN"}], {"PAN": {"id": 0}}, "x")


if __name__ == "__main__":
    unittest.main()
