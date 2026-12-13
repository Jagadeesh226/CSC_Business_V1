"""Registers the follow-up reminders (client Phase 4) as a worker
maintenance job: every worker loop notifies people about pending jobs whose
follow-up time has come, once per job and follow-up time."""

from app.services import follow_up_service
from app.workers import registry

registry.register_maintenance(follow_up_service.run)
