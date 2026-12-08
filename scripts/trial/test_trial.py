"""Tests for the staff-trial scripts (Phase 6.8). Standard library only.

    python3 -m unittest discover -s scripts/trial -p 'test_*.py'

No network and no Docker: the API is replaced by a small fake.
"""

from __future__ import annotations

import datetime as dt
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
sys.path.insert(0, str(HERE))

import setup_trial as st  # noqa: E402


class FakeApi:
    """Records calls; answers from simple in-memory lists."""

    def __init__(self, users=None, vehicles=None, jobs=None, fail_on=None):
        self.users = users or []
        self.vehicles = vehicles or []
        self.jobs = jobs or []
        self.customers: list[dict] = []
        self.calls: list[tuple] = []
        self.fail_on = fail_on  # (method, path, n): fail the n-th such call
        self._seen: dict[tuple, int] = {}
        self._next = 100

    def _id(self) -> int:
        self._next += 1
        return self._next

    def _maybe_fail(self, method, path):
        key = (method, path)
        self._seen[key] = self._seen.get(key, 0) + 1
        if self.fail_on and self.fail_on[:2] == key and self._seen[key] == self.fail_on[2]:
            raise st.ApiError(500, {"detail": "boom"})

    def get(self, path, **query):
        self.calls.append(("GET", path, query))
        if path == "/api/v1/users":
            return {"items": [u for u in self.users if query["search"] in u["email"]]}
        if path == "/api/v1/customers":
            return {"items": [c for c in self.customers if c["phone"] == query["search"]]}
        if path == "/api/v1/vehicles":
            active = query.get("is_active") == "true"
            return {"items": [v for v in self.vehicles if v.get("is_active", True) == active
                              and st.reg_key(query["search"]) in st.reg_key(
                                  v["registration_number"])]}
        if path == "/api/v1/jobs":
            return {"items": [j for j in self.jobs if j["customer_id"] == query["customer_id"]
                              and j["service_id"] == query["service_id"]]}
        raise AssertionError(path)

    def post(self, path, body=None):
        self.calls.append(("POST", path, body))
        self._maybe_fail("POST", path)
        if path == "/api/v1/users":
            user = {"id": self._id(), "email": body["email"], "name": body["name"]}
            self.users.append(user)
            return user
        if path == "/api/v1/customers":
            customer = {"id": self._id(), **body}
            self.customers.append(customer)
            return {"customer": customer, "possible_duplicates": []}
        if path == "/api/v1/vehicles":
            vehicle = {"id": self._id(), "registration_number": body["registration_number"],
                       "customer": {"id": body["customer_id"]},
                       "assigned_to": {"id": body.get("assigned_to")}, "expiries": []}
            self.vehicles.append(vehicle)
            return vehicle
        if path == "/api/v1/jobs":
            job = {"id": self._id(), "customer_id": body["customer_id"],
                   "service_id": body["service_id"], "assignees": []}
            self.jobs.append(job)
            return job
        if path.endswith("/assignments"):
            return {}
        raise AssertionError(path)

    def call(self, method, path, body=None, query=None):
        self.calls.append((method, path, body))
        self._maybe_fail(method, path)
        return {}

    def writes(self, method=None, contains=""):
        return [c for c in self.calls if c[0] != "GET" and (method is None or c[0] == method)
                and contains in c[1]]


def run_main(*args) -> int:
    return st.main(["--admin-email", "owner@example.com", *args])


class NoNetwork:
    def __init__(self, *args, **kwargs):
        raise AssertionError("a guard let the script go on to the network")


class GuardTests(unittest.TestCase):
    """Each guard stops before any prompt or network call."""

    def setUp(self):
        self._api = st.Api
        st.Api = NoNetwork
        os.environ["TRIAL_ADMIN_PASSWORD"] = "unused-in-tests"

    def tearDown(self):
        st.Api = self._api
        os.environ.pop("TRIAL_ADMIN_PASSWORD", None)

    def test_refuses_plain_http(self):
        self.assertEqual(run_main("--base-url", "http://localhost:8080", "--logins-file", "x"), 2)

    def test_refuses_a_site_that_is_not_this_computer(self):
        self.assertEqual(run_main("--base-url", "https://crm.example.in",
                                  "--logins-file", "x"), 2)
        self.assertEqual(run_main("--base-url", "https://crm.example.in",
                                  "--catalogue-only"), 2)

    def test_needs_a_logins_file_for_staff(self):
        self.assertEqual(run_main("--base-url", "https://localhost:8443"), 2)

    def test_whatsapp_number_must_be_an_indian_mobile(self):
        for bad in ("0000000101", "08023456789", "12345"):
            self.assertEqual(run_main("--logins-file", "x", "--whatsapp-test-number", bad), 2)

    def test_fake_phone_numbers_never_get_a_whatsapp_link(self):
        for name, phone, _vehicle in st.CUSTOMERS:
            self.assertFalse(st.re.fullmatch(r"(91)?[6-9]\d{9}", st.digits(phone)), name)


class StaffTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.file = os.path.join(self.tmp.name, "logins.txt")

    def tearDown(self):
        self.tmp.cleanup()

    def test_each_password_is_saved_before_the_next_account_is_made(self):
        api = FakeApi(fail_on=("POST", "/api/v1/users", 2))
        with self.assertRaises(st.ApiError):
            st.ensure_employees(api, self.file, [])
        lines = Path(self.file).read_text().splitlines()
        self.assertEqual(len(lines), 1)
        self.assertTrue(lines[0].startswith("employee1@example.com  Trial-"))

    def test_logins_file_is_readable_only_by_the_owner(self):
        Path(self.file).write_text("")
        os.chmod(self.file, 0o644)
        st.ensure_employees(FakeApi(), self.file, [])
        self.assertEqual(stat.S_IMODE(os.stat(self.file).st_mode), 0o600)

    def test_existing_staff_are_not_made_again(self):
        api = FakeApi(users=[{"id": 1, "email": e, "name": n} for n, e in st.EMPLOYEES])
        st.ensure_employees(api, self.file, [])
        self.assertEqual(api.writes("POST"), [])
        self.assertFalse(os.path.exists(self.file))


class CustomerTests(unittest.TestCase):
    SERVICES = {code: {"id": i, "requires_vehicle": vehicle}
                for i, (code, _c, _n, _t, _f, vehicle, _d) in enumerate(st.SERVICES, 1)}
    STAFF = [{"id": 1, "name": "E1"}, {"id": 2, "name": "E2"}]
    TODAY = dt.date(2026, 12, 5)

    def run_setup(self, api):
        st.ensure_customers(api, self.SERVICES, self.STAFF, None, self.TODAY, [])

    def test_every_vehicle_gets_a_responsible_employee(self):
        api = FakeApi()
        self.run_setup(api)
        made = api.writes("POST", "/api/v1/vehicles")
        self.assertEqual(len(made), sum(1 for c in st.CUSTOMERS if c[2]))
        self.assertTrue(all(body.get("assigned_to") in (1, 2) for _m, _p, body in made))
        self.assertEqual({body["assigned_to"] for _m, _p, body in made}, {1, 2})

    def test_every_job_is_assigned(self):
        api = FakeApi()
        self.run_setup(api)
        self.assertEqual(len(api.writes("POST", "/assignments")), len(st.JOBS))

    def test_unassigned_job_is_assigned_on_rerun(self):
        api = FakeApi()
        self.run_setup(api)
        api.jobs[0]["assignees"] = []
        for j in api.jobs[1:]:
            j["assignees"] = [{"id": 1}]
        before = len(api.writes("POST", "/assignments"))
        self.run_setup(api)
        self.assertEqual(len(api.writes("POST", "/assignments")), before + 1)

    def test_second_run_adds_nothing(self):
        api = FakeApi()
        self.run_setup(api)
        for v in api.vehicles:  # the real API returns the recorded dates
            v["expiries"] = [{"expiry_type": k, "valid_until": "2027-01-01"}
                             for k in ("insurance", "pucc", "fitness", "tax", "permit")]
        for j in api.jobs:
            j["assignees"] = [{"id": 1}]
        before = len(api.writes())
        self.run_setup(api)
        self.assertEqual(len(api.writes()), before)

    def test_unassigned_vehicle_is_given_an_employee_on_rerun(self):
        api = FakeApi()
        self.run_setup(api)
        api.vehicles[0]["assigned_to"] = None
        self.run_setup(api)
        patches = api.writes("PATCH")
        self.assertEqual(len(patches), 1)
        self.assertIn(patches[0][2]["assigned_to"], (1, 2))

    def test_recorded_dates_are_never_overwritten(self):
        api = FakeApi()
        self.run_setup(api)
        first = api.vehicles[0]
        first["expiries"] = [{"expiry_type": "insurance", "valid_until": "2030-01-01"}]
        puts_before = len(api.writes("PUT"))
        self.run_setup(api)
        new_puts = api.writes("PUT")[puts_before:]
        self.assertTrue(new_puts, "missing dates are filled in")
        self.assertFalse(any(f"/vehicles/{first['id']}/expiries/insurance" in p
                             for _m, p, _b in new_puts))

    def test_failed_date_is_filled_in_on_rerun(self):
        api = FakeApi(fail_on=("PUT", "/api/v1/vehicles/102/expiries/pucc", 1))
        with self.assertRaises(st.ApiError):
            self.run_setup(api)
        api.fail_on = None
        api.vehicles[0]["expiries"] = [{"expiry_type": "insurance", "valid_until": "2027-01-01"}]
        self.run_setup(api)
        self.assertIn(("PUT", "/api/v1/vehicles/102/expiries/pucc"),
                      [(m, p) for m, p, _b in api.writes("PUT")])

    def test_vehicle_match_is_exact(self):
        api = FakeApi(vehicles=[{"id": 9, "registration_number": "GA07T10019",
                                 "customer": {"id": 1}, "assigned_to": None}])
        self.assertIsNone(st.find_vehicle(api, "GA07T1001"))
        self.assertEqual(st.find_vehicle(api, "ga 07 t 10019")["id"], 9)

    def test_deactivated_vehicle_is_found(self):
        api = FakeApi(vehicles=[{"id": 9, "registration_number": "GA07T1001", "is_active": False,
                                 "customer": {"id": 1}, "assigned_to": None}])
        self.assertEqual(st.find_vehicle(api, "GA07T1001")["id"], 9)


class CatalogueApi:
    """Empty catalogue; records what the script creates."""

    def __init__(self):
        self.posts: list[tuple] = []
        self._next = 0

    def get(self, path, **query):
        return []

    def post(self, path, body=None):
        self.posts.append((path, body))
        self._next += 1
        return {"id": self._next, **(body or {})}


class CatalogueTests(unittest.TestCase):
    def test_only_the_photo_skips_checking(self):
        api = CatalogueApi()
        st.ensure_catalogue(api, [])
        types = {b["code"]: b for p, b in api.posts if p == "/api/v1/document-types"}
        self.assertIs(types["PHOTO"]["needs_verification"], False)
        others = [b["needs_verification"] for c, b in types.items() if c != "PHOTO"]
        self.assertTrue(others)
        self.assertTrue(all(v is True for v in others))


class TrialShTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = os.path.join(self.tmp.name, "trial")
        # A stand-in docker that only records its arguments: these tests must
        # never touch the real trial (project csc-crm-trial) on this computer.
        self.bin = os.path.join(self.tmp.name, "bin")
        self.docker_log = os.path.join(self.tmp.name, "docker.log")
        os.mkdir(self.bin)
        fake = Path(self.bin, "docker")
        fake.write_text(f'#!/bin/sh\necho "$@" >> "{self.docker_log}"\nexit 1\n')
        fake.chmod(0o755)

    def tearDown(self):
        self.tmp.cleanup()

    def docker_calls(self) -> str:
        return Path(self.docker_log).read_text() if os.path.exists(self.docker_log) else ""

    def sh(self, *args, trial_dir=None):
        env = {**os.environ, "CSC_TRIAL_DIR": trial_dir or self.dir,
               "PATH": self.bin + os.pathsep + os.environ["PATH"]}
        return subprocess.run(["bash", str(HERE / "trial.sh"), *args], env=env,
                              capture_output=True, text=True, input="")

    def test_up_switches_an_old_trial_to_the_local_ocr_engine(self):
        self.sh("init")
        env_file = Path(self.dir, "trial.env")
        old = env_file.read_text().replace("OCR_PROVIDER=local", "OCR_PROVIDER=fake")
        env_file.write_text(old)
        env_file.chmod(0o600)
        result = self.sh("up")  # the stand-in docker fails, after the switch
        text = env_file.read_text()
        self.assertIn("OCR_PROVIDER=local", text)
        self.assertNotIn("OCR_PROVIDER=fake", text)
        self.assertEqual(text, old.replace("OCR_PROVIDER=fake", "OCR_PROVIDER=local"))
        self.assertEqual(stat.S_IMODE(env_file.stat().st_mode), 0o600)
        self.assertIn("local OCR engine", result.stdout)
        self.assertFalse(Path(self.dir, "trial.env.tmp").exists())

    def test_up_leaves_other_ocr_settings_alone(self):
        self.sh("init")
        env_file = Path(self.dir, "trial.env")
        before = env_file.read_text()
        result = self.sh("up")
        self.assertEqual(env_file.read_text(), before)
        self.assertNotIn("local OCR engine", result.stdout)

    def test_init_writes_a_private_settings_file(self):
        result = self.sh("init")
        self.assertEqual(result.returncode, 0, result.stderr)
        env_file = Path(self.dir, "trial.env")
        self.assertEqual(stat.S_IMODE(env_file.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(Path(self.dir).stat().st_mode), 0o700)
        text = env_file.read_text()
        self.assertNotIn(text.split("POSTGRES_PASSWORD=")[1].split()[0], result.stdout)
        self.assertIn("APP_ENV=production", text)
        self.assertIn("OCR_PROVIDER=local", text)
        self.assertNotIn("OCR_PROVIDER=fake", text)

    def test_site_listens_only_on_this_computer(self):
        self.sh("init")
        text = Path(self.dir, "trial.env").read_text()
        self.assertIn("HTTP_PORT=127.0.0.1:8080\n", text)
        self.assertIn("HTTPS_PORT=127.0.0.1:8443\n", text)

    def test_init_never_overwrites(self):
        self.sh("init")
        before = Path(self.dir, "trial.env").read_text()
        result = self.sh("init")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(Path(self.dir, "trial.env").read_text(), before)

    def test_init_refuses_a_folder_inside_the_repository(self):
        inside = str(REPO / "trial-test-should-not-exist")
        result = self.sh("init", trial_dir=inside)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(os.path.exists(inside))

    def test_reset_needs_the_word_delete(self):
        self.sh("init")
        result = self.sh("reset")  # empty answer
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("nothing deleted", result.stderr)
        self.assertEqual(self.docker_calls(), "")


if __name__ == "__main__":
    unittest.main()
