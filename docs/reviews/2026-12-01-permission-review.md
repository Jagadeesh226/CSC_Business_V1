# Review: record-level permissions (Phase 6.7 step 7.2)

- **Branch:** `feat/backend-permission-matrix` (main plus `backend/tests/test_permission_matrix.py`)
- **Reviewer:** review agent, 2026-12-01
- **Scope:** the route matrix checks *who reaches a route*. This review checks *which records they reach*. It covers every STAFF route, plus the admin routes where record rules still apply. Two employees (E1 "Anil", E2 "Bina") and an admin. Records are created as one user and every read and write is tried as the other.
- **Rules used:** `docs/contracts/permissions.md`, `docs/contracts/decisions.md`, and owner decision M4 of 2026-11-24 (any employee may open a job for any customer, and so see that customer's vehicles and documents).

## Verdict

**Approve the matrix test. Two should-fix findings need the backend agent; they do not block it.**

Record-level rules hold on every direct path tried:
- Jobs, fees, payments, receipts, documents, vehicles, reminders, notifications and exports all return 404 (never 403) for another employee's records, and the 404 is the same as for a missing id.
- List filters (`customer_id`, `assigned_to`, `job_id`, `search`, `unassigned`, `payment`) never widen an employee's scope.
- Nested ids are scoped: a fee id or checklist item id from job A gives 404 under job B's path.
- PATCH bodies reject unknown fields (`extra="forbid"`), and admin-only vehicle fields return 403.

The gaps are indirect. They come through the M4 path (an employee who opens a job for a customer) and through the vehicle-intake `resolve` write, which does not use the same rights as other document writes:

- **F1:** an employee can un-verify a document shared with another employee's job. The 11-21 M-1 fix is bypassed by linking the document first.
- **F2:** `vehicle-intake/resolve` needs only read access, even on a closed job.

Three smaller items are left for the owner (F3 to F5).

No blocker.

## Checks run

| Command | Result |
|---|---|
| `uv run pytest -q tests/test_permission_matrix.py` | 449 passed, exit 0 |
| `uv run pytest -q tests/test_zz_probe_record_access.py` (temporary probes) | 23 passed, exit 0. Probes are written so that a pass **confirms** each finding. |
| `uv run pytest -q -p no:cacheprovider` (whole suite, with probes) | 1455 passed in 106 s, exit 0 (1432 without the probes) |
| Appendix below, run as a file | 12 passed, 4 failed (exactly the four marked "fails until Fn fixed"), exit 1; `ruff check` clean |

All runs used `TEST_DATABASE_URL=postgresql+psycopg://csc_test:csc_test_only@localhost:5433/csc_crm_test`. The probe file was deleted afterwards. `bash scripts/check.sh` was not run: review agents do not change code.

## Area table

E1 owns customer C1, job J1, document D1 (photo), payment P1/receipt R1 and vehicle V1. E2 owns C2 and J2. "M4" means E2 has also opened her own job for C1.

| Area | Rule | Verified how | Result |
|---|---|---|---|
| Jobs: read | Employees see only assigned jobs; others get 404, same as a missing id | probe `test_other_employees_job_is_404_everywhere` (GET job, assignments, status-history, checklist, fees, payments; body equals a missing-id 404); existing `test_jobs_api`, `test_job_assignments` | Pass |
| Jobs: write | PATCH, status, fee add and payment on others' jobs get 404 | same probe (PATCH, POST status, POST fees, POST payments) | Pass |
| Jobs: list/search | Filters never widen scope | probe `test_job_list_filters_never_widen_employee_scope` (`customer_id`, `assigned_to=<E1>`, job-number search, title search, `unassigned`, `payment`) | Pass |
| Jobs: mass assignment | PATCH accepts only title, description, due_date, vehicle_id | probe `test_job_patch_rejects_mass_assignment` (status, customer_id, assigned_to, created_by, job_number, service_id all 422) | Pass |
| Jobs: vehicle link | Only the job customer's vehicle | probe `test_job_cannot_link_another_customers_vehicle` (422) | Pass |
| Closed jobs | Read-only for employees; nobody adds or removes people | probe `test_cancelled_job_is_read_only_for_its_employee` (PATCH, fee, upload, new version, verify, payment all 422; admin assign/unassign 422; customer-level upload 403; GET still 200); existing `test_employee_cannot_add_to_closed_job` | Pass. **Exception: vehicle-intake resolve, F2** |
| Fees | Employees add until a payment is received; admin edits/removes | existing `test_job_fees.py` (`test_employee_cannot_add_after_payment_received`, `test_employee_cannot_edit_or_remove_fees`, `test_unassigned_employee_loses_fee_access`) | Pass |
| Fees: nested IDOR | Fee of job A under job B gives 404 | probe `test_fee_id_of_job_a_under_job_b_is_404` (admin PATCH/DELETE) | Pass |
| Payments | Assigned employee or admin; not on cancelled jobs; admin voids | existing `test_who_can_record_and_see_payments`, `test_replay_checks_access_again`, `test_a_key_tells_nothing_about_jobs_you_cannot_see`; probes (cancelled job 422, void by employee 403) | Pass |
| Receipts | Employees see only their jobs' receipts | existing `test_employees_see_only_receipts_of_their_jobs`; probe `test_receipts_and_payments_of_other_jobs` (GET and print 404; `customer_id`, `job_id`, receipt-number and name search all total 0) | Pass |
| Checklist: nested IDOR | Item of another job gives 404, for link and for upload | probe `test_checklist_item_of_another_job_is_404` (link with J1 item under J2; upload with J2 + J1 item; upload naming J1) | Pass |
| Documents: read | Only linked jobs, or customer's open job (M4); 404 and audited | probe `test_other_employees_document_is_404_everywhere` (detail, download, preview, `?version=1`, ocr, `ocr?reveal`, ocr/retry, verify, reject, vehicle-intake, versions; customer list empty with and without archived; review-queue `job_id` 404 and `customer_id` 0); existing `test_employee_document_access` | Pass |
| Documents: review rights | Verify, reject and new version only via a linked job | probe `test_m4_coworker_can_replace_or_verify_only_with_a_linked_job` (403); existing `test_employee_cannot_replace_document_of_someone_elses_job` | Pass. **But see F1 (link first, then replace)** |
| Documents: list fields | Lists must not reveal hidden records | probe `test_m4_coworker_sees_job_ids_of_jobs_she_cannot_open` | **F3** |
| Expiry from document | `document_id` must be readable | probe `test_set_expiry_with_a_hidden_document_is_404` | Pass |
| Vehicles: read | Responsible employee, or customer's open job | probe `test_other_employees_vehicle_is_404_everywhere` (GET, reveal, PATCH, PUT expiry, history, lookups list/start all 404; list by `customer_id`, registration search and `is_active=false` all 0; customer search by registration 0); existing `test_vehicles.py` | Pass |
| Vehicles: reveal/fields | Chassis and engine only for admin or responsible employee; admin-only fields | probe `test_m4_coworker_vehicle_rights` (masked; reveal 403; chassis/engine/assigned_to/customer_id/is_active PATCH 403); probe `test_employee_cannot_create_vehicle_for_someone_else` (403) | Pass. **F5 (contact phone)** |
| Vehicle intake | Read follows the document; identifiers masked | existing `test_reading_access_follows_the_document`, `test_conflict_reveals_nothing_about_the_other_vehicle` | Pass for reads. **F2 for resolve** |
| Lookups / CAPTCHA | Only people who see the vehicle | existing `test_strangers_cannot_see_or_answer_captchas`, `test_waiting_count_drops_when_access_is_lost` | Pass. **F4 (coworker takes over)** |
| Reminders | Visible vehicles only | probe `test_reminders_of_hidden_vehicles` (list 0; done/dismiss 404; vehicle-expiries total and bucket counts 0; work-queue 0); existing `test_reminders_follow_vehicle_access` | Pass |
| Notifications | Own only | probe `test_notification_of_someone_else_is_404` (mark-read 404, read-all marks 0, E1's stays unread); existing `test_notifications_are_private` | Pass |
| Exports | Requester only, 404 for others including admins | existing `test_only_the_person_who_asked`, `test_a_changed_role_withdraws_the_file`; probe `test_export_still_serves_a_job_after_unassignment` | Pass. Known owner note (11-27 F6) re-confirmed, see below |
| Dashboard / work queue | Employee scope "mine"; admin-only counts are null | probe `test_dashboard_and_work_queue_count_only_own_jobs`; existing `test_dashboard.py`, `test_queues.py` | Pass |
| Review queue | Employee: open assigned jobs only; `job_id` filter gives 404 | probe (above); existing `test_employee_queue_hides_other_jobs_and_closed_job_documents` | Pass |
| Collections, tasks, audit log, users, catalogue writes | Admin | route matrix (`ADMIN`) | Pass |
| Customers | Broad by design (view, create, update: Full) | code reading; earlier owner decision on full phone in `GET /customers/{id}` and job responses (reviews 11-20, 11-22) | As designed |

## Findings

### F1. Should-fix: link a shared document, then a new version un-verifies it for another employee's job

- **Where:** `backend/app/services/document_service.py:458-488` (`add_version`), together with `:671-725` (`link_document`). Compare the owner rule in `apply_reject` at `:556-575`.
- **Scenario:**
  1. E1 verifies D1 on J1.
  2. E2 opens J3 for C1 (allowed by M4) and links D1 to J3's PHOTO item: `POST /jobs/{J3}/checklist/{item}/documents`, which gives 201. Linking needs only read access.
  3. E2 now passes `ensure_can_review`, because she is assigned to a linked job.
  4. `POST /documents/{D1}/reject` only flags D1 (owner decision: a verified document shared by 2+ jobs is not un-verified).
  5. But `POST /documents/{D1}/versions` gives 201, sets the status to `uploaded`, and clears `verified_by`. J1's PHOTO item drops from `verified` to `pending`. E2 cannot even see J1.
- **Status:** this is the 11-21 M-1 attack again, by a route the M-1 fix does not cover.
- **Impact:**
  - Another employee's job loses a verified required document and cannot be submitted.
  - The same happens to a `submitted` job, which is not final.
  - The protection that reject gives shared documents is bypassed.
- **Probe:** `test_m4_coworker_unverifies_a_shared_document_with_a_new_version` (passes now, which confirms the finding).
- **Suggested fix:** in `add_version`, apply the same rule as `apply_reject`. If the document is `verified` and linked to 2 or more jobs, refuse with 409 for employees, or for everyone, with a message to upload a new document instead. Owner to choose whether admins may still do it. Optionally also refuse for employees when any linked job is `submitted`.

### F2. Should-fix: `vehicle-intake/resolve` needs only read access, even through a closed job

- **Where:** `backend/app/services/vehicle_intake.py:507-520`. `resolve` calls `get_accessible` only. Unlike verify, reject, OCR review, OCR retry and new version, it does not call `ensure_can_review` or `ensure_no_closed_job`.
- **Scenario (a), M4 coworker:**
  1. E1 uploads an RC for C1 at customer level, with a doubtful registration.
  2. E2 opens any job for C1.
  3. E2's `POST /documents/{rc}/reject` gives 403. But `POST /documents/{rc}/vehicle-intake/resolve {"values":{"registration_number":"GA 07 RC 5005"}}` gives 200.
  4. The vehicle is created with E2 as responsible employee. `GET /vehicles/{id}?reveal=true` then shows E2 the full chassis and engine numbers from the RC.
- **Scenario (b), closed job:**
  1. E1 uploads an RC linked to J1.
  2. The admin cancels J1.
  3. E1's resolve still gives 200 and creates or fills a vehicle from that document. Writes through closed-job documents are refused everywhere else.
- **Probes:** `test_m4_coworker_resolves_a_reading_without_review_rights`, `test_reading_on_a_cancelled_job_can_still_change_the_vehicle` (both pass, which confirms the finding).
- **Suggested fix:**
  - In `resolve`, take `document_service.lock_for_write`, which returns the linked jobs, then call `ensure_no_closed_job(jobs, actor, "use")`.
  - Then require `ensure_can_review` **or** `document.uploaded_by == actor.id`. That is the rule `_may_reveal` already uses at `:390-401`, so the uploader of a customer-level RC can still finish it.
  - Owner decision: whether the vehicle's responsible employee may also resolve.

### F3. Minor: document responses show the ids of jobs the viewer cannot open

- **Where:** `backend/app/services/document_service.py:198` (`job_ids=links[d.id]`), which uses `repo.links_for_documents` without a viewer filter. This affects `GET /customers/{id}/documents`, `GET /documents/{id}` and every response built from `_reads` or `_detail`.
- **Scenario:** with M4, E2 lists C1's documents. D1 shows `job_ids: [J1]`, but `GET /jobs/{J1}` gives 404 for her.
- **Impact:** low. Only integer ids leak, plus the fact that another job uses the document. Elsewhere this is deliberately hidden: the review queue filters jobs per employee, and the 11-21 work-queue review said the queue "never reveals other jobs".
- **Probe:** `test_m4_coworker_sees_job_ids_of_jobs_she_cannot_open`.
- **Suggested fix:** for employees, filter `job_ids` to jobs they are actively assigned to. `open_jobs_for_documents` in `queue_repository` already does this.

### F4. Owner decision: a coworker can fetch and answer another employee's CAPTCHA

- **Where:** `backend/app/services/lookup_service.py:131-142` (`_visible_lookup`), used by `captcha_image` (`:188`) and `answer_captcha` (`:200`). Access is "can see the vehicle", not "requested the lookup".
- **Scenario:**
  1. E1 starts a lookup on her vehicle and it waits for a CAPTCHA.
  2. E2 gets 404, until she opens a job for C1 (M4).
  3. Then `GET /vehicle-lookups/{id}/captcha` gives 200 and `POST .../captcha {"answer":"ABCD"}` gives 202. E2 answers E1's round; a wrong answer uses one of E1's 5 rounds.
- **Context:** `waiting_count` already counts only the requester's own lookups, so the queue treats a lookup as the requester's.
- **Probe:** `test_m4_coworker_can_take_over_a_captcha`.
- **Suggested fix (if the owner agrees):** allow answering only for `lookup.requested_by == actor.id`, or an admin. Reading can stay with anyone who sees the vehicle.

### F5. Owner decision: vehicle contact phone is shown in full in lists

- **Where:** `backend/app/services/vehicle_service.py:163`. `contact_phone` is full in `GET /vehicles` (list and search) and in the detail.
- **Context:**
  - permissions.md §4 lists mobile numbers as sensitive, to be masked "in general-purpose responses".
  - Customer lists mask the phone (`phone_masked`), and the vehicles export masks it.
  - Job responses deliberately show the full customer phone (owner decision, review 11-22).
- **Probe:** `test_m4_coworker_vehicle_rights` (last assertion).
- **Suggested fix:** mask it in the list, keep it full in the detail, matching customers. Or record that the owner keeps it as is.

### Re-confirmed known item (no new finding)

- **Export after unassignment:** 11-27 F6, owner noted. The probe confirms that an employee taken off J1 still downloads the export file that lists J1 until it expires (within a day). Only a role change withdraws it.

### Notes (no action)

- `job_service.update_job`, `change_status` and `fee_service._locked_job` take the job row lock before the access check (`job_service.py:342-345`, `:543-546`). An employee can briefly lock a job she cannot see. The effect is negligible; the order matches the documented lock order.
- Uploading to a customer with no job, while having no open job for that customer, gives 403, not 404. Customers are visible to all staff by design, so this reveals nothing.
- M4 breadth, as designed: an employee who opens any job for a customer can read all of that customer's documents, including archived ones and every old version, and can link verified ones to her job. F1 and F2 are the places where this read access turns into write access.

## Probes to keep as permanent tests

Add these to `backend/tests/test_record_access.py`. Tests marked **(rule holds)** pass today. Tests marked **(fails until Fn fixed)** assert the fixed behaviour.

```python
"""Record-level access with two employees and an admin (review 6.7 7.2)."""

import itertools
import json
from datetime import timedelta

import pytest
from flow_helpers import API, Counter, ok, photo, run_worker, setup_catalogue

from app.repositories.readiness_repository import business_today


@pytest.fixture
def catalogue(client):
    return setup_catalogue(client)


@pytest.fixture
def anil(make_user):
    return make_user("employee", name="Anil One")


@pytest.fixture
def bina(make_user):
    return make_user("employee", name="Bina Two")


@pytest.fixture
def e1(make_client, anil, catalogue):
    return Counter(make_client(anil), catalogue["service"])


@pytest.fixture
def e2(make_client, bina, catalogue):
    return Counter(make_client(bina), catalogue["service"])


@pytest.fixture
def world(client, e1, e2):
    """E1: customer C1, job J1, photo D1, a payment, vehicle V1.
    E2: customer C2, job J2."""
    c1 = e1.new_customer("Ravi Probe", "9811111111")["customer"]
    j1 = e1.open_job(c1["id"], "J1 secret title")
    d1 = e1.upload(j1, "PHOTO", photo())
    pay = ok(e1.take_payment(j1, "50.00"), 201)
    v1 = ok(
        e1.c.post(
            f"{API}/vehicles",
            json={
                "customer_id": c1["id"],
                "registration_number": "GA 07 PR 1001",
                "category": "private_four_wheeler",
                "chassis_number": "MA1CHASSIS0001234",
                "engine_number": "ENG000005678",
                "contact_phone": "9822222222",
            },
        ),
        201,
    )
    c2 = e2.new_customer("Sita Probe", "9833333333")["customer"]
    j2 = e2.open_job(c2["id"], "J2 title")
    return {"c1": c1, "j1": j1, "d1": d1, "pay": pay, "v1": v1, "c2": c2, "j2": j2}


# (rule holds)
def test_other_employees_job_is_404_everywhere(e2, world):
    j1 = world["j1"]["id"]
    c = e2.c
    for method, path, body in [
        ("get", f"/jobs/{j1}", None),
        ("patch", f"/jobs/{j1}", {"title": "x"}),
        ("get", f"/jobs/{j1}/assignments", None),
        ("post", f"/jobs/{j1}/status", {"status": "in_progress"}),
        ("get", f"/jobs/{j1}/status-history", None),
        ("get", f"/jobs/{j1}/checklist", None),
        ("get", f"/jobs/{j1}/fees", None),
        ("post", f"/jobs/{j1}/fees",
         {"fee_type": "service", "description": "x", "amount": "1.00"}),
        ("get", f"/jobs/{j1}/payments", None),
    ]:
        r = getattr(c, method)(f"{API}{path}", **({"json": body} if body else {}))
        assert r.status_code == 404, (method, path, r.status_code, r.text)
    r = c.post(
        f"{API}/jobs/{j1}/payments",
        json={"amount": "1.00", "method": "cash"},
        headers={"Idempotency-Key": "record-access-0001"},
    )
    assert r.status_code == 404
    assert c.get(f"{API}/jobs/999999").json() == c.get(f"{API}/jobs/{j1}").json()


# (rule holds)
def test_job_list_filters_never_widen_employee_scope(e2, anil, world):
    for params in (
        {"customer_id": world["c1"]["id"]},
        {"assigned_to": str(anil.id)},
        {"search": world["j1"]["job_number"]},
        {"search": "J1 secret"},
        {"unassigned": "true"},
        {"payment": "due"},
    ):
        body = ok(e2.c.get(f"{API}/jobs", params=params))
        assert world["j1"]["id"] not in {j["id"] for j in body["items"]}, params
        assert body["total"] == (1 if params == {"payment": "due"} else 0), params


# (rule holds)
def test_job_patch_rejects_mass_assignment(e1, world):
    for extra in (
        {"status": "completed"},
        {"customer_id": world["c2"]["id"]},
        {"assigned_to": 1},
        {"created_by": 1},
        {"job_number": "CSC-1"},
        {"service_id": 1},
    ):
        r = e1.c.patch(f"{API}/jobs/{world['j1']['id']}", json=extra)
        assert r.status_code == 422, (extra, r.text)


# (rule holds)
def test_fee_id_of_job_a_under_job_b_is_404(client, world):
    fee = ok(
        client.post(
            f"{API}/jobs/{world['j1']['id']}/fees",
            json={"fee_type": "department", "description": "x", "amount": "5.00"},
        ),
        201,
    )
    j2 = world["j2"]["id"]
    assert client.patch(
        f"{API}/jobs/{j2}/fees/{fee['id']}", json={"amount": "1.00"}
    ).status_code == 404
    assert client.delete(f"{API}/jobs/{j2}/fees/{fee['id']}").status_code == 404


# (rule holds)
def test_checklist_item_of_another_job_is_404(e1, e2, world):
    j1, j2 = world["j1"], world["j2"]
    item_j1 = e1.item(j1, "PHOTO")["id"]
    assert e2.c.post(
        f"{API}/jobs/{j2['id']}/checklist/{item_j1}/documents",
        json={"document_id": world["d1"]["id"]},
    ).status_code == 404
    assert e2.c.post(
        f"{API}/customers/{world['c2']['id']}/documents",
        files={"file": ("p.png", photo(), "image/png")},
        data={"job_id": str(j2["id"]), "checklist_item_id": str(item_j1)},
    ).status_code == 404
    assert e2.c.post(
        f"{API}/customers/{world['c1']['id']}/documents",
        files={"file": ("p.png", photo(), "image/png")},
        data={"job_id": str(j1["id"])},
    ).status_code == 404


# (rule holds)
def test_other_employees_document_is_404_everywhere(e2, world):
    d1 = world["d1"]["id"]
    c = e2.c
    for method, path, kw in [
        ("get", f"/documents/{d1}", {}),
        ("get", f"/documents/{d1}/download", {}),
        ("get", f"/documents/{d1}/preview", {}),
        ("get", f"/documents/{d1}/download?version=1", {}),
        ("get", f"/documents/{d1}/ocr", {}),
        ("get", f"/documents/{d1}/ocr?reveal=true", {}),
        ("post", f"/documents/{d1}/ocr/retry", {}),
        ("post", f"/documents/{d1}/verify", {"json": {}}),
        ("post", f"/documents/{d1}/reject", {"json": {"reason": "bad"}}),
        ("get", f"/documents/{d1}/vehicle-intake", {}),
        ("post", f"/documents/{d1}/versions",
         {"files": {"file": ("p.png", photo(), "image/png")},
          "data": {"change_reason": "x"}}),
    ]:
        r = getattr(c, method)(f"{API}{path}", **kw)
        assert r.status_code == 404, (method, path, r.status_code, r.text)
    url = f"{API}/customers/{world['c1']['id']}/documents"
    assert ok(c.get(url)) == []
    assert ok(c.get(url, params={"include_archived": "true"})) == []
    assert c.get(
        f"{API}/review-queue", params={"job_id": world["j1"]["id"]}
    ).status_code == 404
    assert ok(
        c.get(f"{API}/review-queue", params={"customer_id": world["c1"]["id"]})
    )["total"] == 0


# (rule holds)
def test_cancelled_job_is_read_only_for_its_employee(client, e1, anil, world):
    j1 = world["j1"]["id"]
    ok(client.post(f"{API}/jobs/{j1}/cancel", json={"reason": "test"}))
    c = e1.c
    assert c.get(f"{API}/jobs/{j1}").status_code == 200
    assert c.patch(f"{API}/jobs/{j1}", json={"title": "x"}).status_code == 422
    assert c.post(
        f"{API}/jobs/{j1}/fees",
        json={"fee_type": "service", "description": "x", "amount": "1.00"},
    ).status_code == 422
    assert c.post(
        f"{API}/customers/{world['c1']['id']}/documents",
        files={"file": ("p.png", photo(), "image/png")},
        data={"job_id": str(j1)},
    ).status_code == 422
    assert c.post(
        f"{API}/documents/{world['d1']['id']}/versions",
        files={"file": ("p.png", photo(), "image/png")},
        data={"change_reason": "x"},
    ).status_code == 422
    assert c.post(
        f"{API}/documents/{world['d1']['id']}/verify", json={}
    ).status_code == 422
    assert e1.take_payment(world["j1"], "1.00").status_code == 422
    assert client.delete(f"{API}/jobs/{j1}/assignments/{anil.id}").status_code == 422
    assert client.post(
        f"{API}/jobs/{j1}/assignments", json={"user_id": anil.id}
    ).status_code == 422
    assert c.post(
        f"{API}/customers/{world['c1']['id']}/documents",
        files={"file": ("p.png", photo(), "image/png")},
    ).status_code == 403


# (rule holds)
def test_receipts_and_payments_of_other_jobs(e2, world):
    pay = world["pay"]
    rid = pay["receipt"]["id"]
    c = e2.c
    assert c.get(f"{API}/receipts/{rid}").status_code == 404
    assert c.post(f"{API}/receipts/{rid}/print").status_code == 404
    assert c.post(
        f"{API}/payments/{pay['id']}/void", json={"reason": "x"}
    ).status_code == 403
    for params in (
        {"customer_id": world["c1"]["id"]},
        {"job_id": world["j1"]["id"]},
        {"search": pay["receipt"]["receipt_number"]},
        {"search": "Ravi Probe"},
    ):
        assert ok(c.get(f"{API}/receipts", params=params))["total"] == 0, params


# (rule holds)
def test_other_employees_vehicle_is_404_everywhere(e2, world):
    v1 = world["v1"]["id"]
    c = e2.c
    assert c.get(f"{API}/vehicles/{v1}").status_code == 404
    assert c.get(f"{API}/vehicles/{v1}?reveal=true").status_code == 404
    assert c.patch(f"{API}/vehicles/{v1}", json={"owner_name": "x"}).status_code == 404
    assert c.put(
        f"{API}/vehicles/{v1}/expiries/insurance", json={"valid_until": "2027-01-01"}
    ).status_code == 404
    assert c.get(f"{API}/vehicles/{v1}/expiries/insurance/history").status_code == 404
    assert c.get(f"{API}/vehicles/{v1}/lookups").status_code == 404
    assert c.post(f"{API}/vehicles/{v1}/lookups").status_code == 404
    for params in (
        {"customer_id": world["c1"]["id"]},
        {"search": "GA07PR1001"},
        {"is_active": "false"},
    ):
        assert ok(c.get(f"{API}/vehicles", params=params))["total"] == 0, params
    assert ok(c.get(f"{API}/customers", params={"search": "GA07PR1001"}))["total"] == 0


# (rule holds)
def test_coworker_on_the_customer_cannot_reveal_or_reassign(e2, bina, world):
    e2.open_job(world["c1"]["id"], "E2 on C1")
    v1 = world["v1"]["id"]
    got = ok(e2.c.get(f"{API}/vehicles/{v1}"))
    assert got["identifiers_masked"] is True
    assert e2.c.get(f"{API}/vehicles/{v1}?reveal=true").status_code == 403
    for body in (
        {"chassis_number": "X" * 17},
        {"engine_number": None},
        {"assigned_to": bina.id},
        {"customer_id": world["c2"]["id"]},
        {"is_active": False},
    ):
        assert e2.c.patch(f"{API}/vehicles/{v1}", json=body).status_code == 403, body


# (rule holds)
def test_reminders_of_hidden_vehicles(e1, e2, db_session, world):
    v1 = world["v1"]["id"]
    when = (business_today(db_session) + timedelta(days=10)).isoformat()
    ok(e1.c.put(f"{API}/vehicles/{v1}/expiries/insurance", json={"valid_until": when}))
    [reminder] = ok(e1.c.get(f"{API}/reminders"))["items"]
    assert ok(e2.c.get(f"{API}/reminders"))["total"] == 0
    assert e2.c.post(
        f"{API}/reminders/{reminder['id']}/done", json={}
    ).status_code == 404
    assert e2.c.post(
        f"{API}/reminders/{reminder['id']}/dismiss", json={"reason": "x"}
    ).status_code == 404
    expiries = ok(e2.c.get(f"{API}/vehicle-expiries"))
    assert expiries["total"] == 0 and sum(expiries["counts"].values()) == 0


# (rule holds)
def test_dashboard_counts_only_own_jobs(e2, world):
    dash = ok(e2.c.get(f"{API}/dashboard"))
    assert dash["scope"] == "mine"
    assert dash["workload"] is None and dash["unassigned_open_jobs"] is None
    assert {j["id"] for j in dash["recent_jobs"]} == {world["j2"]["id"]}
    assert dash["jobs"]["created_today"] == 1


# (fails until F1 fixed)
def test_coworker_cannot_unverify_a_shared_document_by_replacing_it(e1, e2, world):
    d1 = world["d1"]["id"]
    ok(e1.c.post(f"{API}/documents/{d1}/verify", json={}))
    j3 = e2.open_job(world["c1"]["id"], "E2 on C1")
    item = e2.item(j3, "PHOTO")["id"]
    ok(e2.c.post(
        f"{API}/jobs/{j3['id']}/checklist/{item}/documents", json={"document_id": d1}
    ), 201)
    r = e2.c.post(
        f"{API}/documents/{d1}/versions",
        files={"file": ("p.png", photo(), "image/png")},
        data={"change_reason": "x"},
    )
    assert r.status_code == 409
    assert e1.item(world["j1"], "PHOTO")["state"] == "verified"


# (fails until F3 fixed)
def test_document_job_ids_show_only_the_viewers_jobs(e2, world):
    j3 = e2.open_job(world["c1"]["id"], "E2 on C1")
    detail = ok(e2.c.get(f"{API}/documents/{world['d1']['id']}"))
    assert world["j1"]["id"] not in detail["job_ids"]
    assert set(detail["job_ids"]) <= {j3["id"]}


# ---------- vehicle intake (F2) ----------

_n = itertools.count(1)


def _rc(reg):
    script = {
        "fields": {
            "registration_number": list(reg),
            "owner_name": ["RAVI", 0.95],
            "chassis_number": ["MA3FJEB1S00123456", 0.96],
            "engine_number": ["K12MN1234567", 0.94],
            "vehicle_class": ["MOTOR CAR (LMV)", 0.9],
        },
        "raw_text": "CERTIFICATE OF REGISTRATION",
        "n": next(_n),
    }
    return b"\x89PNG\r\n\x1a\n" + b"FAKEOCR:" + json.dumps(script).encode()


@pytest.fixture
def rc_type(client):
    return ok(
        client.post(
            f"{API}/document-types",
            json={
                "code": "RC",
                "name": "Registration certificate",
                "sensitivity": "sensitive",
                "vehicle_role": "registration_certificate",
                "ocr_fields": [
                    {"key": "registration_number", "label": "Reg"},
                    {"key": "owner_name", "label": "Owner"},
                    {"key": "chassis_number", "label": "Chassis", "sensitive": True},
                    {"key": "engine_number", "label": "Engine", "sensitive": True},
                    {"key": "vehicle_class", "label": "Class"},
                ],
            },
        ),
        201,
    )


# (fails until F2 fixed)
def test_coworker_without_review_rights_cannot_resolve_a_reading(
    e1, e2, rc_type, db_session, world
):
    doc = ok(
        e1.c.post(
            f"{API}/customers/{world['c1']['id']}/documents",
            files={"file": ("rc.png", _rc(("GA07RC50?5", 0.3)), "image/png")},
            data={"document_type_id": str(rc_type["id"])},
        ),
        201,
    )
    run_worker(db_session, expect=1)
    e2.open_job(world["c1"]["id"], "E2 on C1")
    r = e2.c.post(
        f"{API}/documents/{doc['id']}/vehicle-intake/resolve",
        json={"values": {"registration_number": "GA 07 RC 5005"}},
    )
    assert r.status_code == 403


# (fails until F2 fixed)
def test_reading_on_a_cancelled_job_cannot_change_vehicles(
    client, e1, rc_type, db_session, world
):
    j1 = world["j1"]
    doc = ok(
        e1.c.post(
            f"{API}/customers/{world['c1']['id']}/documents",
            files={"file": ("rc.png", _rc(("GA07RC60?6", 0.3)), "image/png")},
            data={"document_type_id": str(rc_type["id"]), "job_id": str(j1["id"])},
        ),
        201,
    )
    run_worker(db_session, expect=1)
    ok(client.post(f"{API}/jobs/{j1['id']}/cancel", json={"reason": "test"}))
    r = e1.c.post(
        f"{API}/documents/{doc['id']}/vehicle-intake/resolve",
        json={"values": {"registration_number": "GA 07 RC 6006"}},
    )
    assert r.status_code == 422
```

Tests for F4 and F5 depend on the owner's decision and are not included. The probes that confirmed them, `test_m4_coworker_can_take_over_a_captcha` and the contact-phone assertion, are summarised under F4 and F5.

## Requests for other owners

- **Backend agent:**
  - fix F1 and F2;
  - F3 is optional;
  - add the tests above.
- **Project owner:**
  - decide F4 (CAPTCHA answer: requester only?);
  - decide F5 (mask vehicle contact phone in lists?);
  - decide whether admins may replace a shared verified document (F1).
- **Contract changes:** none needed for F1 to F4. F5 would change the meaning of `VehicleRead.contact_phone` in lists, or add a `contact_phone_masked` field, which needs contract review.
