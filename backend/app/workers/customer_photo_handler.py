"""The ``customer_photo`` task: find the customer's picture on a document.

The work is in ``customer_photo_service``; this registers it, and the sweep
that queues documents nobody has looked at yet.
"""

from sqlalchemy.orm import Session

from app.services import customer_photo_service as service
from app.workers import registry

registry.register(
    service.TASK_TYPE,
    service.run_customer_photo,
    on_final_failure=service.on_failed,
)


def sweep(db: Session) -> None:
    service.queue_waiting(db)  # queues work; it does not put anything right


registry.register_maintenance(sweep)
