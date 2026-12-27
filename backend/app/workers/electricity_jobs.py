"""Electricity bills in the background: the ``electricity_lookup`` task
(one search on the payment site), and the once-a-day reminders.

The site is asked before any lock is taken; then, holding the search's lock
and only if it is still waiting, the bill is saved. What the site answers
that is not a bill (an unknown number, the site down) is the person's
answer, not a failure of the task: nothing is repeated behind their back.
"""

from sqlalchemy.orm import Session

from app.models import ElectricityLookup
from app.repositories import electricity_repository as repo
from app.schemas.electricity import LookupStatus
from app.services import electricity_service as service
from app.services.integration import electricity
from app.workers import registry
from app.workers.registry import TaskInfo


def run_electricity_lookup(db: Session, info: TaskInfo) -> dict:
    lookup_id = int(info.payload["lookup_id"])
    lookup = db.get(ElectricityLookup, lookup_id)
    if lookup is None or lookup.status != LookupStatus.PENDING.value:
        return {"skipped": "not pending"}
    account = lookup.contract_account
    try:
        found = electricity.get_provider().find(account)
    except electricity.ElectricitySiteError as exc:
        service.mark_failed(db, lookup_id, str(exc))
        return {"lookup_id": lookup_id, "found": False}
    lookup = repo.lock_lookup(db, lookup_id)
    if lookup is None or lookup.status != LookupStatus.PENDING.value:
        return {"skipped": "not pending"}
    return {"lookup_id": lookup_id, "bill_id": service.save_found(db, lookup, found)}


def on_lookup_failed(db: Session, info: TaskInfo, error: str) -> None:
    service.mark_failed(db, int(info.payload["lookup_id"]), electricity.NOT_RESPONDED)


registry.register(
    service.TASK_TYPE, run_electricity_lookup, on_final_failure=on_lookup_failed
)
registry.register_maintenance(service.recover_stuck)
registry.register_maintenance(service.run_daily)
