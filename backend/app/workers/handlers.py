"""Imports every module that registers task handlers.

The worker imports this at start-up.
"""

from app.workers import (
    birthday_jobs,  # noqa: F401 - daily birthday notifications
    customer_photo_handler,  # noqa: F401 - registers customer_photo
    document_read_handler,  # noqa: F401 - registers document_read_ocr
    electricity_jobs,  # noqa: F401 - electricity bills: searches, reminders
    export_handler,  # noqa: F401 - registers report_export
    follow_up_jobs,  # noqa: F401 - follow-up reminders
    ocr_handler,  # noqa: F401 - registers document_ocr
    ops_jobs,  # noqa: F401 - heartbeat housekeeping
    reminder_jobs,  # noqa: F401 - daily expiry check
)
