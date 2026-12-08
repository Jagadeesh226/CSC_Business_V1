"""Customers who still owe money.

A job's balance is its active fees less its received (not voided) payments,
exactly as in its payment summary. Dues are jobs that are not cancelled
(completed included) whose balance is above zero; overpaid and settled jobs
are not dues. Admins see all dues; employees only those on jobs they are
actively assigned to. Reading dues is not audited (owner decision, as for
reports)."""

import math

from sqlalchemy.orm import Session

from app.core.masking import mask_phone
from app.models import Customer, User
from app.repositories import customer_repository, dues_repository
from app.schemas.dues import CustomerDues, DueJob, DuesListResponse
from app.services.customer_service import ZERO, dues_visible_to, search_filters
from app.services.payment_summary import summarize


def list_dues(
    db: Session,
    viewer: User,
    *,
    page: int,
    page_size: int,
    search: str | None = None,
    customer_id: int | None = None,
) -> DuesListResponse:
    filters = search_filters(search, viewer)
    if filters is None:
        # A phone-style query with fewer than 4 digits matches nothing.
        return DuesListResponse(
            items=[],
            total=0,
            page=page,
            page_size=page_size,
            total_pages=0,
            customer_count=0,
            total_due=ZERO,
        )
    conditions = customer_repository.search_conditions(**filters)
    if customer_id is not None:
        conditions.append(Customer.id == customer_id)
    visible_to = dues_visible_to(viewer)
    rows, count, total_due = dues_repository.list_debtors(
        db,
        offset=(page - 1) * page_size,
        limit=page_size,
        customer_conditions=conditions,
        visible_to=visible_to,
    )
    jobs: dict[int, list[DueJob]] = {}
    for job, service, fees_total, paid in dues_repository.due_jobs_for_customers(
        db, [customer.id for customer, _, _ in rows], visible_to
    ):
        # The same calculation as the job page's payment summary.
        money = summarize(fees_total, paid)
        jobs.setdefault(job.customer_id, []).append(
            DueJob(
                id=job.id,
                job_number=job.job_number,
                title=job.title,
                service_name=job.service_name
                or (service.name if service is not None else None),
                status=job.status,
                created_at=job.created_at,
                fees_total=money.fees_total,
                paid=money.paid,
                balance=money.balance,
            )
        )
    return DuesListResponse(
        items=[
            CustomerDues(
                id=customer.id,
                name=customer.name,
                phone_masked=mask_phone(customer.phone),
                total_due=customer_total.quantize(ZERO),
                job_count=job_count,
                jobs=jobs.get(customer.id, []),
            )
            for customer, customer_total, job_count in rows
        ],
        # The same number as customer_count, by design (see the schema).
        total=count,
        page=page,
        page_size=page_size,
        total_pages=math.ceil(count / page_size) if count else 0,
        customer_count=count,
        total_due=total_due.quantize(ZERO),
    )
