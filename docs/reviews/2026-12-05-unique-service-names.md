# Review: unique service names (backend)

- Branch: `feat/backend-unique-service-names`, commit `24c9a8d` (`git diff origin/main...HEAD`)
- Frontend cross-check: `feat/frontend-*` worktree `agent-a575aa8fecb62b820`, commit `03239ab`, `frontend/src/components/AddServiceForm.tsx`
- Reviewer: independent review agent. Static reading only. No database, no Docker, no tests run, nothing committed.

## Summary

The backend change does what the owner asked and copies the service-category pattern exactly:
- the model has an `Index` on `lower(name)`
- `name_taken` runs on create, and on rename with `exclude_id`
- `_commit_unique` and `_add_unique` turn a race into a 409
- the migration refuses to run, with a readable list, when names already clash

I found no blocking defects. Trimming happens in the schema (`Name200`, `strip_whitespace=True`) before the comparison. A PATCH that sends the service's current name, even in another case, is allowed. A failed create leaves no audit row. The migration chain has one head (`d4e5f6a7b8c0`). Raising inside `upgrade()` is safe on PostgreSQL.

There are two substantive findings:
- **S-1 (frontend):** the add-service heuristic breaks when the clashing service is inactive.
- **S-2 (deployment):** a database with duplicate names fails the one-shot `migrate` service, so the API never starts.

The rest are notes.

The existing `test_concurrent_duplicate_create_is_conflict` takes the right path in practice. It cannot catch a regression, though, because its fake `User(id=0)` gives the same `ConflictError` through a foreign-key failure (N-6).

## Findings

### Blocking

None.

### Substantive

**S-1: The add-service form misbehaves when the same-named service is inactive** (frontend, `AddServiceForm.tsx:113-121`; backend messages `catalogue_service.py:173,177`)

How the heuristic handles each backend message:

| Backend 409 detail | Heuristic result | Effect |
|---|---|---|
| `A service with this name already exists.` | name-taken | "Pick it from the list instead." Correct for active services. |
| `A service with this code already exists.` | code clash | Fetches all services. Reuses a same-name service in the same category, otherwise retries with a suffix. Correct. |
| `A service with this code or name already exists.` (race, create) | code clash, because the text contains "code" | Fetches the list. Reuses the racer's service if it is in the same category (good: covers double-submit). Otherwise retries with a suffix, the pre-check now reports "name", and the form shows name-taken. Sensible, one extra round trip. |

So the messages themselves are handled sensibly. The mismatch is with inactive services, which the owner decision deliberately keeps holding their names:

1. **Code clash with an inactive twin.** An admin deactivated "PAN card" (code `PAN_CARD`). Someone types "PAN card" in the New Job form under the same category.
   - The generated code `PAN_CARD` clashes, and the backend checks code first, so it returns "code".
   - `GET /api/v1/services` has no `active` filter, so the `find` at line 120 matches the inactive service and returns it with `fresh: false`.
   - The form then posts document requirements to that inactive catalogue entry.
   - Creating the job then fails with "Service is inactive and cannot be used for new jobs." (`job_service.py:151-152`).
2. **Name clash with an inactive twin** (different category or different code). The form says "Pick it from the list instead." The New Job list only shows active services, so the user hits a dead end. The real remedy is to reactivate the old service, which the backend comment at `catalogue_service.py:174-175` also says.

Fix (frontend; report to the frontend agent):
- In the reuse `find`, require `s.is_active` (and an active category).
- When the matching service is inactive, show something like "A service with this name exists but is switched off. Ask an admin to reactivate it in Services."

Optionally, the backend could say "inactive" in the name-taken detail. That is an owner decision because the detail text is user-visible, but it is not a contract change.

**S-2: Duplicate names in production stop the whole deploy, not just the migration** (`migrations/versions/d4e5f6a7b8c0_unique_service_names.py:73-77`, with `infra/compose.prod.yaml:69-81`)

In `compose.prod.yaml`, `migrate` is a one-shot `alembic upgrade head` service, and `api` waits on `condition: service_completed_successfully`.

Scenario: the live database already has, say, "Voter ID" and "voter id". The upgrade raises `DuplicateServiceNamesError`, `migrate` exits non-zero, and `api` never starts. The staff lose the CRM until someone renames the services. The rename screen is the API that is now down, so the owner must either redeploy the old image or edit the table by hand with SQL.

The upgrade itself is safe: nothing changes and the message is readable in `docker compose logs migrate`. The risk is purely operational.

Fix (owner, or backend agent with owner approval): before deploying this release, run the finder's query read-only against production, or use the Services screen to look for case-only twins, and rename them first. Ideally the release note or runbook includes the SQL:

```sql
SELECT lower(name), array_agg(id || ':' || code)
FROM services
GROUP BY lower(name)
HAVING count(*) > 1;
```

Phase 6.8 is a staff trial with real data, so this matters now.

### Notes

**N-1: The update path reports any commit-time `IntegrityError` as a name clash** (`catalogue_service.py:219`)

Scenario: two admins PATCH the same service at once.
- A: `{"fee_type": "fixed", "default_service_fee": 250}` on a variable service.
- B: `{"default_service_fee": null}`, read while the service was still variable, so its Python check passes.

A commits first. B's UPDATE, which sets only the dirty column, then violates `ck_services_fixed_fee_required`. B now gets 409 "A service with this name already exists." Before this change it got a 500.

The new behaviour is better than a 500, but the message is wrong. `update_category` has the same pre-existing pattern.

Fix (optional): in `_commit_unique`, read `exc.orig.diag.constraint_name` and use the name message only for `uq_services_name_lower`. Otherwise use a generic "This service was changed by someone else; reload and try again."

**N-2: The race-path tests cannot tell which index fired, and the rename race test checks less than it could** (`tests/test_unique_service_names.py:102-128`)

- The create race test matches `"name already exists"`, which also matches "code **or name** already exists". It is valid only because `PAN-RACE` is a fresh code.
- Both tests use the real `admin_user`, so they are not exposed to the fake-user foreign-key problem in N-6. They do fail for the right reason: with no index, the create test would raise nothing.
- Optional tightening: assert that `__cause__` is absent and that the service count is unchanged. For rename, assert there is no `service_updated` audit row and the stored name is unchanged.
- `test_rename_to_another_services_name_is_conflict` also does not assert that no audit row was written. The pre-check runs before `_apply`, so none is written.

**N-3: Python `str.lower()` and PostgreSQL `lower()` can disagree for some non-ASCII text** (`catalogue_repository.py:30`)

This depends on the database's ctype (examples: `ẞ`, the dotted capital I). Where they disagree, the pre-check misses a clash. The index still catches it, but on create the user then gets the "code or name" message. This is harmless and the same as for categories.

Fix (optional): compare `func.lower(model.name) == func.lower(name)` so both sides use the database's rules.

**N-4: The duplicate finder matches the index; surrounding spaces are handled by the API only** (migration `:41-48`)

The query uses `lower(name)` with no `btrim`. That is consistent with the index, so the check and the index cannot disagree. "Ignoring surrounding spaces" is enforced by schema trimming.

I confirmed `catalogue_service.create_service` is the only code that inserts services. No migration seeds service rows, so untrimmed names can only come from manual SQL. This is acceptable. If wanted, `lower(btrim(name))` could be used in both the index and the finder, but only as a new migration.

**N-5: Offline mode and lint**

- `alembic upgrade --sql` (offline mode) would fail in `find_duplicate_names`, because a mock bind cannot run `.all()`. The project uses online mode only (`compose.prod.yaml`), so this is a note.
- `ruff check` on the migration reports `ISC004` at line 58, which is new, plus the alembic-template `UP035`, `UP007` and `I001` warnings that the previous migration also has. `scripts/check.sh` lints only `app tests`, so these do not fail the checks.
- The other three changed files are clean under `ruff check` and `ruff format --check`.

**N-6: Why `test_concurrent_duplicate_create_is_conflict` can pass for the wrong reason** (`tests/test_catalogue_api.py:391-443`; explanation only, not fixed)

The intended path:
1. `first` flushes `DocumentType(code="RACE")` without committing.
2. The second thread's `create_document_type`, with the pre-check patched out, reaches `_add_unique`. Its INSERT blocks on `first`'s uncommitted unique key.
3. `first.commit()` runs after `join(timeout=1)`.
4. The blocked INSERT fails with a unique violation, and `_add_unique` raises `ConflictError`.

In practice this is the path taken. If the thread is slow and reaches the INSERT after the commit, it still hits the unique violation.

The flaw is that `actor = User(id=0, role="admin")` is not a real user, and `audit_logs.user_id` has a foreign key to `users.id`. Suppose the unique key on `document_types.code` were dropped, or the INSERT stopped clashing for any other reason:
- The INSERT succeeds.
- `_audit` adds `AuditLog(user_id=0)`.
- `_commit_unique`'s commit fails on the foreign key.
- That `IntegrityError` is turned into the same `ConflictError("A document type with this code already exists.")`.

The test would still pass. It asserts only the exception type, not its cause. It therefore cannot detect the regression it was written for (review L-1).

Same family, pre-existing: the test's `TRUNCATE document_types ... CASCADE`, before and after, removes the document types seeded by migration `f3c7a9e2b1d4` for every later test in the session. It also cascades to requirements and checklist items.

Fix direction (not applied): use a committed real user, cleaned up afterwards, or assert on the cause before conversion. Re-seed instead of truncating.

## What I verified

- **Create path.** Trims, because the schema strips whitespace. Then checks code, then name (case-insensitive, inactive services included). A 409 at the pre-check leaves no row and no audit row; the test checks both counts. In a race, the flush or commit `IntegrityError` becomes 409 "code or name", and the rollback discards the audit row.
- **Update path.**
  - The name check runs only when `name` is sent, uses `exclude_id`, and runs before any mutation.
  - Sending the current name, in any case, is allowed and audited as a `name` change only if the text actually differs.
  - A PATCH without `name` skips the check.
  - Commit goes through `_commit_unique`. A rename race becomes 409 with the name message.
  - A concurrent PATCH of other fields cannot lose the rename, because SQLAlchemy updates only dirty columns. See N-1 for the mislabelled check-constraint case.
- **Audit.** `service_created` is written on success only. `service_updated` is written with the changed fields only when something changed. Neither is written on a 409.
- **Model and migration parity.** Same index name and expression (`lower(name)`, unique). Mirrors `uq_service_categories_name_lower`.
- **Migration chain.** `down_revision` is `c3d4e5f6a7b9`, the previous head. A scan of all 27 revisions finds exactly one head, `d4e5f6a7b8c0`. The revision id is unique.
- **Upgrade and downgrade.** Upgrade runs the read-only finder first, then `CREATE UNIQUE INDEX`. Downgrade drops the index by name with `table_name`.
- **Raising inside `upgrade()` on PostgreSQL.** `env.py` uses `context.begin_transaction()` with the default `transaction_per_migration=False`. The exception is a Python exception raised before any DDL, so the transaction is not in an aborted state. It propagates out of `begin_transaction()`, which rolls back. `alembic_version` is not advanced. If several revisions were applied in the same run, they all roll back together, so "nothing is changed" holds for the whole run.
- **Duplicate finder.** Groups by `lower(name)`, the same key as the index, and orders by key and id. The test checks that every member of each group is listed and that a non-duplicate is not, and that the upgrade succeeds after renaming. The downgrade and upgrade run inside the test's rolled-back transaction. That transaction holds an ACCESS EXCLUSIVE lock on `services` until rollback; harmless because tests run serially (no xdist).
- **`test_direct_duplicate_insert_violates_the_index`.** Uses `make_service`, so no fake user. It fails for the right reason: it matches `uq_services_name_lower` in the error.
- **Tests and fake users.** The new tests use `client` and `admin_user` (real users) only. None of them uses `User(id=0)`.
- **Contract.** No route, schema or status change. 409 is already documented. Existing frontend tests use the "code" and "name" messages, which are unchanged. The only new text is the race-only "code or name" message.
- **Commands run.**
  - `python3 -m py_compile` on the four changed files: OK.
  - `.venv/bin/ruff check` and `ruff format --check` on them: results as in N-5.
  - `git status` is clean afterwards.

## Resolution (6 Dec 2026)

| Finding | Outcome |
|---|---|
| S-1 inactive same-named service | Fixed in the frontend (`e60fa70`, branch `feat/frontend-preview-version`): the add form never reuses or adds documents to a switched-off service and tells the admin to ask for it to be switched on. |
| S-2 duplicates stop the deploy | Accepted as a deploy step: before upgrading any live server, run the read-only duplicate query above and rename duplicates first. The trial database has no duplicates. |
| N-1 any IntegrityError called a name clash | Fixed (`adb99da`): `update_service` returns the name 409 only for `uq_services_name_lower`; other violations are raised as before. New test `test_other_integrity_errors_on_update_are_not_called_a_name_clash`. |
| N-2 loose race tests | Fixed (`adb99da`): exact-message matches, service count unchanged on create, no `service_updated` audit row and name unchanged on rename (API and race paths). |
| N-3 Python vs PostgreSQL lower() | Accepted: the index still blocks the clash; only the message differs. |
| N-4 trimming by API only | Accepted as is. |
| N-5 lint / offline mode | ISC004 fixed (`adb99da`); offline mode not used. |
| N-6 pre-existing race test | Not changed here; left as a separate follow-up. |

Checks: `bash scripts/check.sh backend` on `csc_crm_test` exit 0, 1474 passed. Mutation: putting back "every IntegrityError is a name clash" in `update_service` made the new test fail.
