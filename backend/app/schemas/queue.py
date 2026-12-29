from datetime import date, datetime
from enum import StrEnum

from pydantic import BaseModel, ConfigDict

from app.schemas.catalogue import DocumentTypeRef
from app.schemas.document import DocumentStatus
from app.schemas.job import CustomerRef
from app.schemas.vehicle_intake import IntakeKind, IntakeStatus


class WorkQueueSummary(BaseModel):
    """What the signed-in user has to do next. Employees count only open
    jobs they are assigned to; admins count every open job."""

    # The centre's date (Asia/Kolkata) used for "overdue" and "due today".
    as_of: date
    # Documents waiting for a person (GET /review-queue).
    documents_to_review: int
    # GET /jobs?readiness=... for each of these.
    jobs_missing_documents: int
    jobs_processing: int
    # Pending jobs whose required documents are all done.
    jobs_ready_to_submit: int
    # GET /jobs?follow_up_due=true: pending jobs whose follow-up time has come.
    jobs_follow_up_due: int
    # GET /jobs?due=overdue and ?due=today.
    jobs_overdue: int
    jobs_due_today: int
    # Vehicle readings (RCs and vehicle status screenshots) waiting for a
    # person: fields OCR was unsure about, changes to accept, a
    # registration conflict, or a screenshot that matched no vehicle. For
    # employees: ones they uploaded or whose vehicle they are responsible
    # for, of documents they may open. Listed by
    # GET /review-queue?vehicle_readings=true (same rule, same total).
    vehicle_readings_to_check: int
    # Open vehicle expiry reminders the viewer can act on, ready to send or
    # still waiting for a WhatsApp number (GET /reminders?status=open).
    reminders_to_send: int
    # The viewer's unread notifications (GET /notifications?unread=true).
    unread_notifications: int
    # GET /jobs?payment=due: jobs (completed ones too) with money to collect.
    jobs_with_balance_due: int
    # Admins only (GET /jobs?unassigned=true); null for employees.
    unassigned_jobs: int | None
    # Admins only (GET /jobs?payment=overpaid): paid more than the fees, or
    # paid and then cancelled; to settle with the customer; null for employees.
    jobs_overpaid: int | None


class ReviewKind(StrEnum):
    OCR_CHECK = "ocr_check"  # OCR read it: confirm the fields
    OCR_FAILED = "ocr_failed"  # OCR could not read it: read it by hand
    MANUAL = "manual"  # not read by OCR: check and verify it by hand
    # A vehicle reading waits (GET /review-queue?vehicle_readings=true):
    # open GET /documents/{document_id}/vehicle-intake.
    VEHICLE_READING = "vehicle_reading"


class ReviewJobRef(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    job_number: str
    title: str
    status: str


class ReviewQueueItem(BaseModel):
    document_id: int
    filename: str
    status: DocumentStatus
    current_version: int
    document_type: DocumentTypeRef | None
    customer: CustomerRef
    # Open jobs using this document that the viewer can see.
    jobs: list[ReviewJobRef]
    review_kind: ReviewKind
    # OCR fields missing or read with low confidence (ocr_check only).
    flagged_fields: int | None
    # When the current version was uploaded: the queue is oldest first.
    waiting_since: datetime
    # vehicle_reading only: which reading and its status.
    reading_kind: IntakeKind | None = None
    reading_status: IntakeStatus | None = None


class ReviewQueueResponse(BaseModel):
    items: list[ReviewQueueItem]
    total: int
    page: int
    page_size: int
    total_pages: int
