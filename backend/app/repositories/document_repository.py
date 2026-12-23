from sqlalchemy import (
    ColumnElement,
    and_,
    case,
    delete,
    exists,
    false,
    func,
    or_,
    select,
    true,
)
from sqlalchemy.orm import Session, aliased

from app.models import (
    Document,
    DocumentType,
    DocumentVersion,
    Job,
    JobAssignment,
    JobChecklistItem,
    JobDocument,
    User,
    VehicleIntake,
)


def add(db: Session, obj):
    db.add(obj)
    db.flush()
    return obj


def needs_check_clause() -> ColumnElement[bool]:
    """Does a document need checking? A SQL expression correlated to
    ``Document``, so the review queue and document reads share one rule.

    A document can be used by several jobs whose checklist items froze
    different values (owner decision, 7 Dec 2026):
    - it needs checking if any checklist item of a job that is not
      cancelled, using it, froze ``needs_verification`` true;
    - if it is used only by cancelled jobs, their items decide (the same
      "any" rule), so a cancelled job's record keeps reading the same;
    - if no checklist item uses it (a customer document uploaded on its
      own, or a job's extra file), the document type's current value
      decides; with no type, it needs checking.
    """
    item = aliased(JobChecklistItem)
    link = aliased(JobDocument)
    job = aliased(Job)
    doc_type = aliased(DocumentType)

    def any_item(*conditions: ColumnElement[bool]) -> ColumnElement[bool]:
        return (
            select(link.id)
            .join(item, item.id == link.checklist_item_id)
            .join(job, job.id == link.job_id)
            .where(link.document_id == Document.id, *conditions)
            # Explicit: inside ``job_link_needs_check`` the document is two
            # levels up, beyond automatic correlation (which would add a
            # second, uncorrelated ``documents`` to the subquery).
            .correlate(Document)
            .exists()
        )

    live = job.status != "cancelled"
    type_value = (
        select(doc_type.needs_verification)
        .where(doc_type.id == Document.document_type_id)
        .correlate(Document)
        .scalar_subquery()
    )
    return case(
        (any_item(live, item.needs_verification.is_(True)), true()),
        (any_item(live), false()),
        (any_item(item.needs_verification.is_(True)), true()),
        (any_item(), false()),
        else_=func.coalesce(type_value, true()),
    )


def job_link_needs_check(*conditions: ColumnElement[bool]) -> ColumnElement[bool]:
    """A job uses the document (correlated to ``Document``) through a link
    that needs checking, and matches ``conditions`` (on ``Job``,
    ``JobDocument``). Review S-2: the job filter of the review queue, the
    employee queue and who may verify or reject go by the job, not only by
    the document.

    A link through a checklist item needs checking when that item froze
    true. A link without an item (a job's extra file) has no frozen value,
    so the document-level rule decides for it."""
    item = aliased(JobChecklistItem)
    return (
        select(JobDocument.id)
        .join(Job, Job.id == JobDocument.job_id)
        .outerjoin(item, item.id == JobDocument.checklist_item_id)
        .where(
            JobDocument.document_id == Document.id,
            or_(
                item.needs_verification.is_(True),
                and_(JobDocument.checklist_item_id.is_(None), needs_check_clause()),
            ),
            *conditions,
        )
        .exists()
    )


def assigned_job_needs_check(
    db: Session,
    user_id: int,
    document_id: int,
    closed_statuses: tuple[str, ...] = (),
) -> bool:
    """The user is assigned to a job, not in ``closed_statuses``, whose link
    to the document needs checking (see ``job_link_needs_check``)."""
    return bool(
        db.scalar(
            select(
                job_link_needs_check(
                    _active_assignment(user_id), Job.status.not_in(closed_statuses)
                )
            ).where(Document.id == document_id)
        )
    )


def needs_check_for(db: Session, document_ids: list[int]) -> dict[int, bool]:
    """``needs_check_clause`` for each document, in one query."""
    if not document_ids:
        return {}
    rows = db.execute(
        select(Document.id, needs_check_clause()).where(Document.id.in_(document_ids))
    )
    return {document_id: bool(value) for document_id, value in rows}


def get_document(db: Session, document_id: int) -> Document | None:
    return db.get(Document, document_id)


def lock_document(db: Session, document_id: int) -> Document | None:
    return db.scalar(
        select(Document)
        .where(Document.id == document_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def linked_job_ids(db: Session, document_id: int) -> list[int]:
    return list(
        db.scalars(
            select(JobDocument.job_id)
            .where(JobDocument.document_id == document_id)
            .order_by(JobDocument.job_id)
        )
    )


def links_for_documents(db: Session, document_ids: list[int]) -> dict[int, list[int]]:
    result: dict[int, list[int]] = {d: [] for d in document_ids}
    if document_ids:
        rows = db.execute(
            select(JobDocument.document_id, JobDocument.job_id)
            .where(JobDocument.document_id.in_(document_ids))
            .order_by(JobDocument.job_id)
        )
        for document_id, job_id in rows:
            result[document_id].append(job_id)
    return result


def lock_jobs(db: Session, job_ids: list[int]) -> list[Job]:
    """Row-lock jobs in id order (lock order: jobs before documents)."""
    if not job_ids:
        return []
    return list(
        db.scalars(
            select(Job)
            .where(Job.id.in_(job_ids))
            .order_by(Job.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    )


def _active_assignment(user_id: int):
    return exists().where(
        JobAssignment.job_id == Job.id,
        JobAssignment.user_id == user_id,
        JobAssignment.unassigned_at.is_(None),
    )


def assigned_to_open_job_of_customer(
    db: Session, user_id: int, customer_id: int, final_statuses: tuple[str, ...]
) -> bool:
    return bool(
        db.scalar(
            select(
                exists().where(
                    Job.customer_id == customer_id,
                    Job.status.not_in(final_statuses),
                    _active_assignment(user_id),
                )
            )
        )
    )


def assigned_job_ids(db: Session, user_id: int, job_ids: set[int]) -> set[int]:
    """Which of ``job_ids`` the user is assigned to now."""
    if not job_ids:
        return set()
    return set(
        db.scalars(
            select(JobAssignment.job_id).where(
                JobAssignment.job_id.in_(job_ids),
                JobAssignment.user_id == user_id,
                JobAssignment.unassigned_at.is_(None),
            )
        )
    )


def assigned_to_linked_job(db: Session, user_id: int, document_id: int) -> bool:
    return bool(
        db.scalar(
            select(
                exists().where(
                    JobDocument.document_id == document_id,
                    JobDocument.job_id == Job.id,
                    _active_assignment(user_id),
                )
            )
        )
    )


def list_customer_documents(
    db: Session,
    customer_id: int,
    *,
    include_archived: bool,
    status: str | None,
    only_for_user_jobs: int | None,
) -> list[Document]:
    stmt = select(Document).where(Document.customer_id == customer_id)
    if not include_archived:
        stmt = stmt.where(Document.archived_at.is_(None))
    if status is not None:
        stmt = stmt.where(Document.status == status)
    if only_for_user_jobs is not None:
        stmt = stmt.where(
            exists().where(
                JobDocument.document_id == Document.id,
                JobDocument.job_id == Job.id,
                _active_assignment(only_for_user_jobs),
            )
        )
    return list(
        db.scalars(stmt.order_by(Document.created_at.desc(), Document.id.desc()))
    )


def list_versions(db: Session, document_id: int) -> list[DocumentVersion]:
    return list(
        db.scalars(
            select(DocumentVersion)
            .where(DocumentVersion.document_id == document_id)
            .order_by(DocumentVersion.version)
        )
    )


def get_version(db: Session, document_id: int, version: int) -> DocumentVersion | None:
    return db.scalar(
        select(DocumentVersion).where(
            DocumentVersion.document_id == document_id,
            DocumentVersion.version == version,
        )
    )


def users_by_id(db: Session, user_ids: set[int]) -> dict[int, User]:
    ids = {i for i in user_ids if i is not None}
    if not ids:
        return {}
    return {u.id: u for u in db.scalars(select(User).where(User.id.in_(ids)))}


# ---------- checklists ----------


def checklist_items(db: Session, job_id: int) -> list[JobChecklistItem]:
    return list(
        db.scalars(
            select(JobChecklistItem)
            .where(JobChecklistItem.job_id == job_id)
            .order_by(JobChecklistItem.sort_order, JobChecklistItem.id)
        )
    )


def get_checklist_item(db: Session, item_id: int) -> JobChecklistItem | None:
    return db.get(JobChecklistItem, item_id)


def documents_for_job_items(db: Session, job_id: int) -> list[tuple[int, Document]]:
    """(checklist_item_id, document) for a job's non-archived linked documents."""
    rows = db.execute(
        select(JobDocument.checklist_item_id, Document)
        .join(Document, Document.id == JobDocument.document_id)
        .where(
            JobDocument.job_id == job_id,
            JobDocument.checklist_item_id.is_not(None),
            Document.archived_at.is_(None),
        )
        .order_by(Document.id)
    )
    return [(item_id, doc) for item_id, doc in rows]


def lock_saved_documents(
    db: Session, customer_id: int, type_ids: set[int], statuses: tuple[str, ...]
) -> list[Document]:
    """A customer's live documents of these types that may be used for a new
    job (not archived, not flagged), locked in id order; the best first:
    verified before unchecked, then the newest."""
    docs = db.scalars(
        select(Document)
        .where(
            Document.customer_id == customer_id,
            Document.document_type_id.in_(type_ids),
            Document.archived_at.is_(None),
            Document.reuse_blocked_at.is_(None),
            Document.status.in_(statuses),
        )
        .order_by(Document.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).all()
    return sorted(docs, key=lambda d: (d.status == "verified", d.id), reverse=True)


def read_for_vehicle(db: Session, document: Document, vehicle_id: int) -> bool:
    """The document's current version was read as this vehicle's."""
    return (
        db.scalar(
            select(VehicleIntake.id).where(
                VehicleIntake.document_id == document.id,
                VehicleIntake.document_version == document.current_version,
                VehicleIntake.vehicle_id == vehicle_id,
                VehicleIntake.status.not_in(("mismatch", "conflict")),
            )
        )
        is not None
    )


def used_without_check(db: Session, document_id: int) -> bool:
    """A job that is not cancelled counts this document as received without
    a check (its checklist item froze needs_verification false)."""
    return (
        db.scalar(
            select(JobDocument.id)
            .join(
                JobChecklistItem, JobChecklistItem.id == JobDocument.checklist_item_id
            )
            .join(Job, Job.id == JobDocument.job_id)
            .where(
                JobDocument.document_id == document_id,
                Job.status != "cancelled",
                JobChecklistItem.needs_verification.is_(False),
            )
            .limit(1)
        )
        is not None
    )


def link_exists(db: Session, job_id: int, document_id: int) -> bool:
    return (
        db.scalar(
            select(JobDocument.id).where(
                JobDocument.job_id == job_id, JobDocument.document_id == document_id
            )
        )
        is not None
    )


def item_link_exists(
    db: Session, job_id: int, document_id: int, checklist_item_id: int
) -> bool:
    return (
        db.scalar(
            select(JobDocument.id).where(
                JobDocument.job_id == job_id,
                JobDocument.document_id == document_id,
                JobDocument.checklist_item_id == checklist_item_id,
            )
        )
        is not None
    )


def remove_item_link(
    db: Session, job_id: int, document_id: int, checklist_item_id: int
) -> None:
    """Remove one job's link of a document to a checklist item."""
    db.execute(
        delete(JobDocument).where(
            JobDocument.job_id == job_id,
            JobDocument.document_id == document_id,
            JobDocument.checklist_item_id == checklist_item_id,
        )
    )


def single_items_of_document(db: Session, document_id: int) -> list[JobChecklistItem]:
    """Single-document checklist items this document is attached to."""
    return list(
        db.scalars(
            select(JobChecklistItem)
            .join(JobDocument, JobDocument.checklist_item_id == JobChecklistItem.id)
            .where(
                JobDocument.document_id == document_id,
                JobChecklistItem.allow_multiple.is_(False),
            )
        )
    )
