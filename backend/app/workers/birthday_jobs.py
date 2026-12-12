"""Registers the once-a-day birthday notification as a worker maintenance
job: every worker loop calls it, and it does its work only on the first
call of each business day."""

from app.services import birthday_service
from app.workers import registry

registry.register_maintenance(birthday_service.run_daily)
