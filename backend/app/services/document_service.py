"""Customer documents: upload, versions, verification, archive and access.

Access (owner decisions):
- Admins: every document.
- Employees: documents used by a job they are assigned to, plus all of a
  customer's documents while they are assigned to one of that customer's
  open jobs (so they can find and reuse them).
- Verifying or rejecting: the employee assigned to a job the document is used
  by, or an admin. Archiving: admins only (documents are never deleted).

Locks: writes lock the related job rows first (id order), then the document,
matching the job -> user lock order used elsewhere. Every file access and
change is audited; audit details never contain file contents or OCR values.
"""

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.storage import get_storage
from app.models import (
    Customer,
    Document,
    DocumentType,
    DocumentVersion,
    Job,
    JobChecklistItem,
    JobDocument,
    User,
)
from app.repositories import document_repository as repo
from app.schemas.catalogue import DocumentTypeRef
from app.schemas.document import (
    ChecklistDocument,
    ChecklistItemRead,
    ChecklistResponse,
    ChecklistState,
    DocumentDetail,
    DocumentRead,
    DocumentStatus,
    DocumentVersionRead,
)
from app.schemas.job import FINAL_STATUSES, AssigneeRef, JobStatus
from app.services import (
    audit_service,
    customer_photo_service,
    document_pages,
    job_service,
    notification_service,
    task_queue,
)
from app.services.errors import (
    BusinessRuleError,
    ConflictError,
    NotFoundError,
    PermissionDeniedError,
)
from app.services.file_validation import CheckedFile
from app.services.integration.ocr_fields import canonical_type

DOCUMENT_NOT_FOUND = "Document not found."
# States in which a document still occupies a single-document checklist item.
_ACTIVE_STATES = (
    DocumentStatus.UPLOADED.value,
    DocumentStatus.PROCESSING.value,
    DocumentStatus.NEEDS_REVIEW.value,
    DocumentStatus.VERIFIED.value,
)


def _now() -> datetime:
    return datetime.now(UTC)


def _audit(db: Session, action: str, document_id: int, actor: User, **details):
    audit_service.record(
        db,
        action=action,
        entity_type="document",
        entity_id=document_id,
        user_id=actor.id,
        details={k: v for k, v in details.items() if v is not None} or None,
    )


# ---------- access ----------


def can_access(db: Session, document: Document, user: User) -> bool:
    if job_service.is_admin(user):
        return True
    return repo.assigned_to_linked_job(
        db, user.id, document.id
    ) or repo.assigned_to_open_job_of_customer(
        db, user.id, document.customer_id, FINAL_STATUSES
    )


def _deny(db: Session, document: Document | None, user: User) -> None:
    """404 for a missing or forbidden document; forbidden attempts on real
    documents are audited (requirements: audit denied access)."""
    if document is not None:
        db.rollback()
        _audit(db, "document_access_denied", document.id, user)
        db.commit()
    raise NotFoundError(DOCUMENT_NOT_FOUND)


def get_accessible(db: Session, document_id: int, user: User) -> Document:
    document = repo.get_document(db, document_id)
    if document is None or not can_access(db, document, user):
        _deny(db, document, user)
    return document


def lock_for_write(db: Session, document_id: int, user: User):
    """Lock the document's jobs then the document; check read access.

    If the document gained or lost a job link between reading the links and
    locking it, the caller is asked to retry, so the closed-job check
    always sees every job the document belongs to.
    """
    document = get_accessible(db, document_id, user)
    job_ids = repo.linked_job_ids(db, document.id)
    jobs = repo.lock_jobs(db, job_ids)
    document = repo.lock_document(db, document_id)
    if repo.linked_job_ids(db, document_id) != job_ids:
        raise ConflictError("The document changed while saving. Please retry.")
    return document, jobs


def ensure_can_review(db: Session, document: Document, user: User) -> None:
    if job_service.is_admin(user):
        return
    if not repo.assigned_to_linked_job(db, user.id, document.id):
        raise PermissionDeniedError(
            "Only the employee assigned to a job using this document, or an "
            "admin, can verify or reject it."
        )


NO_CHECK_NEEDED = "This document does not need checking."
NOT_YOUR_CHECK = (
    "Only the employee assigned to a job that needs this document checked, "
    "or an admin, can verify or reject it."
)


def document_needs_check(db: Session, document: Document) -> bool:
    """Owner decisions (7 Dec 2026): documents of a type with
    needs_verification false are kept and shown but never checked, and each
    job keeps the value its checklist item froze when the job was made. A
    document used by several jobs needs checking if any of them (not
    cancelled) does; see ``document_repository.needs_check_clause``."""
    return repo.needs_check_for(db, [document.id])[document.id]


def ensure_needs_check(db: Session, document: Document, user: User) -> None:
    """Refuse verifying or rejecting a document that needs no check (422).
    Review S-2: an employee must also be assigned to a job whose link to
    the document needs checking (403); admins go by the document-level rule.
    Replacing a file keeps the wider ``ensure_can_review`` right, so staff
    of a no-check job can still replace their photo."""
    if not document_needs_check(db, document):
        raise BusinessRuleError(NO_CHECK_NEEDED)
    if not job_service.is_admin(user) and not repo.assigned_job_needs_check(
        db, user.id, document.id
    ):
        raise PermissionDeniedError(NOT_YOUR_CHECK)


def ensure_version(document: Document, version: int | None) -> None:
    """Refuse an action made on a version that is no longer the current
    one (a new file was uploaded while someone was reviewing)."""
    if version is not None and version != document.current_version:
        raise ConflictError(
            f"A newer version of this document was uploaded (version "
            f"{document.current_version}). Reload and review that one."
        )


def ensure_not_only_cancelled(jobs: list[Job]) -> None:
    """Owner rule (6 Dec 2026): a cancelled job is read-only for everyone.
    A document-level change is refused when every job using the document is
    cancelled; a document also used by an active job can still be changed
    through that job. A document used by no job is not affected."""
    if jobs and all(j.status == JobStatus.CANCELLED.value for j in jobs):
        raise BusinessRuleError(job_service.JOB_CANCELLED)


def ensure_no_closed_job(jobs: list[Job], user: User, action: str) -> None:
    """Documents of completed/cancelled jobs are a record; employees cannot
    change them (admins can correct completed ones). Callers check
    ensure_not_only_cancelled (or job_service.ensure_not_cancelled) first,
    which applies to admins too."""
    if job_service.is_admin(user):
        return
    closed = [j.job_number for j in jobs if j.status in FINAL_STATUSES]
    if closed:
        raise BusinessRuleError(
            f"Cannot {action} a document used by a closed job ({closed[0]})."
        )


def ensure_open_for_check(
    db: Session, document: Document, jobs: list[Job], user: User, action: str
) -> None:
    """Checking (verify, reject, read again): like ``ensure_no_closed_job``,
    except for an employee with an open job that needs this document checked.
    A saved document can reach a new job before anyone checked it, and the
    closed job it was first used for must not leave it uncheckable."""
    if job_service.is_admin(user) or repo.assigned_job_needs_check(
        db, user.id, document.id, FINAL_STATUSES
    ):
        return
    ensure_no_closed_job(jobs, user, action)


# ---------- reading ----------


def _type_refs(db: Session, docs: list[Document]) -> dict[int, DocumentType]:
    ids = {d.document_type_id for d in docs if d.document_type_id}
    return {i: db.get(DocumentType, i) for i in ids}


def _ref(users: dict[int, User], user_id: int | None) -> AssigneeRef | None:
    user = users.get(user_id) if user_id else None
    return AssigneeRef.model_validate(user) if user else None


def _reusable_flag(document: Document, needs_check: bool) -> bool:
    """The ``reusable`` flag on document reads.

    Not flagged; and for a type that needs no check, also live (not
    archived, not rejected), matching what ``link_document`` accepts
    (owner rule, 7 Dec 2026). Types that need checking keep the old
    meaning (not flagged), since their verification is shown separately."""
    if document.reuse_blocked_at is not None:
        return False
    if needs_check:
        return True
    return document.archived_at is None and document.status in _ACTIVE_STATES


def _reads(
    db: Session, docs: list[Document], viewer: User | None = None
) -> list[DocumentRead]:
    links = repo.links_for_documents(db, [d.id for d in docs])
    if viewer is not None and not job_service.is_admin(viewer):
        # Employees see only the jobs they work on, not every job that uses
        # a shared document (review 7.2 F3).
        mine = repo.assigned_job_ids(
            db, viewer.id, {j for ids in links.values() for j in ids}
        )
        links = {d: [j for j in ids if j in mine] for d, ids in links.items()}
    types = _type_refs(db, docs)
    checks = repo.needs_check_for(db, [d.id for d in docs])
    users = repo.users_by_id(
        db, {u for d in docs for u in (d.uploaded_by, d.verified_by)}
    )
    return [
        DocumentRead(
            id=d.id,
            customer_id=d.customer_id,
            document_type=DocumentTypeRef.model_validate(types[d.document_type_id])
            if d.document_type_id
            else None,
            filename=d.filename,
            content_type=d.content_type,
            size_bytes=d.size_bytes,
            page_count=d.page_count,
            current_version=d.current_version,
            status=d.status,
            rejection_reason=d.rejection_reason,
            uploaded_by=_ref(users, d.uploaded_by),
            created_at=d.created_at,
            verified_by=_ref(users, d.verified_by),
            verified_at=d.verified_at,
            archived_at=d.archived_at,
            archive_reason=d.archive_reason,
            reusable=_reusable_flag(d, checks[d.id]),
            needs_verification=checks[d.id],
            reuse_block_reason=d.reuse_block_reason,
            job_ids=links[d.id],
        )
        for d in docs
    ]


def get_document(db: Session, document_id: int, viewer: User) -> DocumentDetail:
    document = get_accessible(db, document_id, viewer)
    _audit(db, "document_viewed", document.id, viewer)
    db.commit()
    return _detail(db, document, viewer)


def get_detail(
    db: Session, document: Document, viewer: User | None = None
) -> DocumentDetail:
    return _detail(db, document, viewer)


def _detail(
    db: Session, document: Document, viewer: User | None = None
) -> DocumentDetail:
    versions = repo.list_versions(db, document.id)
    users = repo.users_by_id(db, {v.uploaded_by for v in versions})
    return DocumentDetail(
        **_reads(db, [document], viewer)[0].model_dump(),
        versions=[
            DocumentVersionRead(
                version=v.version,
                original_filename=v.original_filename,
                content_type=v.content_type,
                size_bytes=v.size_bytes,
                sha256=v.sha256,
                page_count=v.page_count,
                change_reason=v.change_reason,
                uploaded_by=_ref(users, v.uploaded_by),
                uploaded_at=v.uploaded_at,
            )
            for v in versions
        ],
    )


def list_customer_documents(
    db: Session,
    customer_id: int,
    viewer: User,
    *,
    include_archived: bool = False,
    status: DocumentStatus | None = None,
) -> list[DocumentRead]:
    if db.get(Customer, customer_id) is None:
        raise NotFoundError("Customer not found.")
    only_for = None
    if not job_service.is_admin(viewer) and not repo.assigned_to_open_job_of_customer(
        db, viewer.id, customer_id, FINAL_STATUSES
    ):
        only_for = viewer.id  # just the documents of their own jobs
    docs = repo.list_customer_documents(
        db,
        customer_id,
        include_archived=include_archived,
        status=status.value if status else None,
        only_for_user_jobs=only_for,
    )
    return _reads(db, docs, viewer)


def read_file(
    db: Session, document_id: int, viewer: User, version: int | None, inline: bool
) -> tuple[DocumentVersion, bytes]:
    """Decrypt a version for preview/download; always audited."""
    document = get_accessible(db, document_id, viewer)
    number = version or document.current_version
    stored = repo.get_version(db, document.id, number)
    if stored is None:
        raise NotFoundError("Version not found.")
    data = get_storage().load(stored.storage_key)
    _audit(
        db,
        "document_previewed" if inline else "document_downloaded",
        document.id,
        viewer,
        version=number,
    )
    db.commit()
    return stored, data


# ---------- writing ----------


def _store(
    db: Session,
    document: Document,
    file: CheckedFile,
    version: int,
    actor: User,
    change_reason: str | None,
) -> str:
    storage_key = get_storage().save(file.data)
    repo.add(
        db,
        DocumentVersion(
            document_id=document.id,
            version=version,
            storage_key=storage_key,
            original_filename=file.filename,
            content_type=file.content_type,
            size_bytes=file.size_bytes,
            sha256=file.sha256,
            page_count=file.page_count,
            change_reason=change_reason,
            uploaded_by=actor.id,
        ),
    )
    document.filename = file.filename
    document.storage_key = storage_key
    document.content_type = file.content_type
    document.size_bytes = file.size_bytes
    document.sha256 = file.sha256
    document.page_count = file.page_count
    document.current_version = version
    return storage_key


def _commit_or_discard(db: Session, storage_key: str) -> None:
    """Commit; if that fails, remove the file just written so no orphan
    encrypted file is left without a database row."""
    try:
        db.commit()
    except Exception:
        db.rollback()
        get_storage().delete(storage_key)
        raise


ITEM_HAS_DOCUMENT = (
    "This checklist item already has a document. Upload a new version of it instead."
)
ITEM_FILE_CHANGED = "New file uploaded to the checklist item."


def _item_document(db: Session, item: JobChecklistItem) -> Document:
    """The one live document of a single-document checklist item."""
    docs = [
        doc
        for item_id, doc in repo.documents_for_job_items(db, item.job_id)
        if item_id == item.id and doc.status in _ACTIVE_STATES
    ]
    if len(docs) != 1:
        raise ConflictError(ITEM_HAS_DOCUMENT)
    return docs[0]


def _occupied(db: Session, item: JobChecklistItem) -> bool:
    """A single-document checklist item already has a live document."""
    return any(
        item_id == item.id and doc.status in _ACTIVE_STATES
        for item_id, doc in repo.documents_for_job_items(db, item.job_id)
    )


SCREENSHOT_IMAGES_ONLY = "A vehicle status screenshot must be a PNG or JPEG image."


def check_file_for_type(
    db: Session, document_type_id: int | None, content_type: str
) -> None:
    """A vehicle status screenshot is a phone screenshot: PNG or JPEG."""
    if document_type_id is None or content_type in ("image/png", "image/jpeg"):
        return
    doc_type = db.get(DocumentType, document_type_id)
    if doc_type is not None and doc_type.vehicle_role == "vehicle_status_screenshot":
        raise BusinessRuleError(SCREENSHOT_IMAGES_ONLY)


def upload(
    db: Session,
    customer_id: int,
    file: CheckedFile,
    actor: User,
    *,
    document_type_id: int | None = None,
    job_id: int | None = None,
    checklist_item_id: int | None = None,
) -> DocumentDetail:
    if db.get(Customer, customer_id) is None:
        raise NotFoundError("Customer not found.")
    if checklist_item_id is not None and job_id is None:
        raise BusinessRuleError("A checklist item needs its job_id.")

    item = None
    replaced: Document | None = None
    if job_id is not None:
        job = repo.lock_jobs(db, [job_id])
        if not job:
            raise NotFoundError(job_service.JOB_NOT_FOUND)
        job = job[0]
        job_service.ensure_job_access(db, job.id, actor)
        if job.customer_id != customer_id:
            raise BusinessRuleError("That job belongs to another customer.")
        job_service.ensure_not_cancelled(job)
        ensure_no_closed_job([job], actor, "add")
        if checklist_item_id is not None:
            item = repo.get_checklist_item(db, checklist_item_id)
            if item is None or item.job_id != job.id:
                raise NotFoundError("Checklist item not found.")
            if (
                document_type_id is not None
                and document_type_id != item.document_type_id
            ):
                raise BusinessRuleError(
                    "The document type does not match the checklist item."
                )
            document_type_id = item.document_type_id
            if not item.allow_multiple and _occupied(db, item):
                if item.needs_verification:
                    raise ConflictError(ITEM_HAS_DOCUMENT)
                replaced = _item_document(db, item)
    elif not job_service.is_admin(actor) and not repo.assigned_to_open_job_of_customer(
        db, actor.id, customer_id, FINAL_STATUSES
    ):
        raise PermissionDeniedError(
            "You can add customer documents only while assigned to one of the "
            "customer's open jobs."
        )

    check_file_for_type(db, document_type_id, file.content_type)
    if replaced is not None:
        # Owner intent (7 Dec 2026, review S-2): a no-check item that already
        # holds a document can take a new file. Lock the document (after the
        # job, as when linking) so its links cannot change meanwhile.
        replaced = repo.lock_document(db, replaced.id)
        if repo.linked_job_ids(db, replaced.id) == [job.id]:
            # Used only by this job: a new version, exactly like replace.
            return add_version(db, replaced.id, file, ITEM_FILE_CHANGED, actor)

    if document_type_id is not None and item is None:
        doc_type = db.get(DocumentType, document_type_id)
        if doc_type is None:
            raise NotFoundError("Document type not found.")
        if not doc_type.is_active:
            raise BusinessRuleError("That document type is no longer in use.")

    document = repo.add(
        db,
        Document(
            customer_id=customer_id,
            job_id=job_id,
            document_type_id=document_type_id,
            uploaded_by=actor.id,
            filename=file.filename,
            storage_key="pending",
            content_type=file.content_type,
            size_bytes=file.size_bytes,
            sha256=file.sha256,
            page_count=file.page_count,
            current_version=1,
            status=DocumentStatus.UPLOADED.value,
        ),
    )
    storage_key = _store(db, document, file, 1, actor, None)
    if replaced is not None:
        # Shared with other jobs: they keep the old document untouched; this
        # job's item moves to the new one.
        repo.remove_item_link(db, job_id, replaced.id, checklist_item_id)
    if job_id is not None:
        repo.add(
            db,
            JobDocument(
                job_id=job_id,
                document_id=document.id,
                checklist_item_id=checklist_item_id,
                linked_by=actor.id,
            ),
        )
    if replaced is not None:
        _audit(
            db,
            "document_relinked",
            replaced.id,
            actor,
            job_id=job_id,
            checklist_item_id=checklist_item_id,
            old_document_id=replaced.id,
            new_document_id=document.id,
        )
    _audit(
        db,
        "document_uploaded",
        document.id,
        actor,
        job_id=job_id,
        checklist_item_id=checklist_item_id,
        content_type=file.content_type,
        size_bytes=file.size_bytes,
    )
    _queue_ocr(db, document, actor)
    _commit_or_discard(db, storage_key)
    return _detail(db, document, actor)


def _queue_ocr(db: Session, document: Document, actor: User) -> None:
    """If the document's type lists OCR fields, read it in the background:
    the document waits in 'processing' until OCR puts it up for review.
    The task is queued in this transaction (it exists only if the upload is
    saved) and keyed by document version, so it is queued once."""
    from app.workers import ocr_handler

    if not ocr_handler.wants_ocr(db, document):
        return
    document.status = DocumentStatus.PROCESSING.value
    task_queue.enqueue(
        db,
        ocr_handler.TASK_TYPE,
        ocr_handler.idempotency_key(document.id, document.current_version),
        {"document_id": document.id, "version": document.current_version},
        created_by=actor.id,
    )


# For new-customer document reads (document_read_service).
queue_ocr = _queue_ocr


PAGE_ADDED = "Another page was added."


def add_page(
    db: Session,
    document_id: int,
    file: CheckedFile,
    actor: User,
    version: int | None = None,
) -> DocumentDetail:
    """Add the page(s) of ``file`` after the ones the document has (owner
    request, 26 Dec 2026). The result is its next version, with the same
    rules as uploading one: it is read and checked again.

    The files are joined before any lock is taken, as it can take a second;
    a version that arrived meanwhile is noticed under the lock (409)."""
    document = get_accessible(db, document_id, actor)
    ensure_can_review(db, document, actor)
    ensure_version(document, version)
    if document.archived_at is not None:
        raise BusinessRuleError("An archived document cannot get another page.")
    # Refused for pictures-only types before any work.
    check_file_for_type(db, document.document_type_id, document_pages.PDF)
    current = repo.get_version(db, document_id, document.current_version)
    both = document_pages.joined(
        document_pages.Part(
            get_storage().load(current.storage_key), current.content_type
        ),
        document_pages.Part(file.data, file.content_type),
        document.filename,
    )
    return add_version(
        db, document_id, both, PAGE_ADDED, actor, page_added_to=current.version
    )


def add_version(
    db: Session,
    document_id: int,
    file: CheckedFile,
    change_reason: str,
    actor: User,
    *,
    page_added_to: int | None = None,
) -> DocumentDetail:
    """``page_added_to``: the version ``file`` was made from by adding pages
    to it; refused if it is no longer the current one."""
    document, jobs = lock_for_write(db, document_id, actor)
    ensure_version(document, page_added_to)
    # Replacing a file un-verifies it, so it needs the same right as
    # verifying or rejecting (review M-1).
    ensure_can_review(db, document, actor)
    if document.archived_at is not None:
        raise BusinessRuleError("An archived document cannot get new versions.")
    check_file_for_type(db, document.document_type_id, file.content_type)
    ensure_not_only_cancelled(jobs)
    ensure_no_closed_job(jobs, actor, "replace")
    if len(jobs) >= 2 and not job_service.is_admin(actor):
        # Same rule as rejecting: other jobs rely on this file, so an
        # employee cannot change it for them (review 7.2 F1), whatever its
        # status (a reused photo is never verified; review S-1). An admin
        # can, to correct a mistake.
        verified = document.status == DocumentStatus.VERIFIED.value
        raise ConflictError(
            f"This {'verified ' if verified else ''}document is used by other "
            "jobs, so only an admin can replace its file. Upload a new "
            "document for this job instead."
        )
    if document.status == DocumentStatus.REJECTED.value:
        # Reviving a rejected document must not give a single-document
        # checklist item a second live document (review L-1).
        for item in repo.single_items_of_document(db, document.id):
            if _occupied(db, item):
                raise ConflictError(
                    f"'{item.document_type_name}' already has another document "
                    "for this job."
                )
    version = document.current_version + 1
    storage_key = _store(db, document, file, version, actor, change_reason)
    if page_added_to is None:
        # Another file. With a page added, the earlier pages are still there
        # and a profile picture taken from them is still right.
        customer_photo_service.document_withdrawn(db, document, actor)
    # A new file must be checked again.
    document.status = DocumentStatus.UPLOADED.value
    document.verified_by = None
    document.verified_at = None
    document.rejection_reason = None
    notification_service.document_handled(db, document.id)
    details = {} if page_added_to is None else {"page_added": True}
    _audit(db, "document_version_added", document.id, actor, version=version, **details)
    _queue_ocr(db, document, actor)
    _commit_or_discard(db, storage_key)
    return _detail(db, document, actor)


def apply_verify(db: Session, document: Document, jobs: list[Job], actor: User) -> None:
    """Verify an already locked document (caller commits)."""
    ensure_can_review(db, document, actor)
    ensure_needs_check(db, document, actor)
    if document.archived_at is not None:
        raise BusinessRuleError("An archived document cannot be verified.")
    if document.status not in (
        DocumentStatus.UPLOADED.value,
        DocumentStatus.NEEDS_REVIEW.value,
    ):
        raise BusinessRuleError(
            f"A {document.status} document cannot be verified."
            + (
                " Upload a new version instead."
                if document.status == "rejected"
                else ""
            )
        )
    ensure_not_only_cancelled(jobs)
    ensure_open_for_check(db, document, jobs, actor, "verify")
    document.status = DocumentStatus.VERIFIED.value
    document.verified_by = actor.id
    document.verified_at = _now()
    notification_service.document_handled(db, document.id)
    _audit(
        db, "document_verified", document.id, actor, version=document.current_version
    )


def verify(
    db: Session, document_id: int, actor: User, version: int | None = None
) -> DocumentDetail:
    document, jobs = lock_for_write(db, document_id, actor)
    ensure_version(document, version)
    ensure_can_review(db, document, actor)
    ensure_needs_check(db, document, actor)
    ensure_not_only_cancelled(jobs)
    # A document read by OCR is verified through the OCR review, so its
    # extracted values are always looked at (review L-6).
    from app.models import OcrResult

    pending_review = db.scalar(
        select(OcrResult.id).where(
            OcrResult.document_id == document.id,
            OcrResult.document_version == document.current_version,
            OcrResult.reviewed_at.is_(None),
        )
    )
    if pending_review is not None:
        raise BusinessRuleError(
            "This document was read by OCR: confirm its fields in the OCR "
            "review to verify it."
        )
    apply_verify(db, document, jobs, actor)
    db.commit()
    return _detail(db, document, actor)


def apply_reject(
    db: Session, document: Document, jobs: list[Job], reason: str, actor: User
) -> None:
    """Reject an already locked document (caller commits)."""
    ensure_can_review(db, document, actor)
    ensure_needs_check(db, document, actor)
    # Before the shared-document flag below, which is a change too.
    ensure_not_only_cancelled(jobs)
    if document.archived_at is not None:
        raise BusinessRuleError("An archived document cannot be rejected.")
    if document.status == DocumentStatus.REJECTED.value:
        raise BusinessRuleError("The document is already rejected.")
    if document.status == DocumentStatus.PROCESSING.value:
        raise BusinessRuleError("Wait for processing to finish before rejecting.")
    if len(jobs) >= 2 and (
        document.status == DocumentStatus.VERIFIED.value
        or repo.used_without_check(db, document.id)
    ):
        # Owner decision: a document shared by several jobs is not taken
        # away from the jobs already relying on it; it is flagged so it
        # cannot be used for any new job (verified, or received by a job
        # that needs no check; review S-1). One that every job is still
        # waiting to have checked is simply rejected, so each job asks for
        # a new one (23 Dec 2026: saved documents are shared unchecked).
        if document.reuse_blocked_at is not None:
            raise BusinessRuleError(
                "The document is already flagged and cannot be reused."
            )
        document.reuse_blocked_at = _now()
        document.reuse_blocked_by = actor.id
        document.reuse_block_reason = reason
        customer_photo_service.document_withdrawn(db, document, actor)
        _audit(
            db,
            "document_reuse_blocked",
            document.id,
            actor,
            reason=reason,
            job_ids=[j.id for j in jobs],
        )
        return
    ensure_open_for_check(db, document, jobs, actor, "reject")
    document.status = DocumentStatus.REJECTED.value
    customer_photo_service.document_withdrawn(db, document, actor)
    notification_service.document_handled(db, document.id)
    document.rejection_reason = reason
    document.verified_by = None
    document.verified_at = None
    _audit(
        db,
        "document_rejected",
        document.id,
        actor,
        reason=reason,
        job_ids=[j.id for j in jobs],
    )


def reject(
    db: Session,
    document_id: int,
    reason: str,
    actor: User,
    version: int | None = None,
) -> DocumentDetail:
    document, jobs = lock_for_write(db, document_id, actor)
    ensure_version(document, version)
    apply_reject(db, document, jobs, reason, actor)
    db.commit()
    return _detail(db, document, actor)


def archive(db: Session, document_id: int, reason: str, actor: User) -> DocumentDetail:
    """Admin only (enforced by the route)."""
    document, jobs = lock_for_write(db, document_id, actor)
    ensure_not_only_cancelled(jobs)
    if document.archived_at is not None:
        raise BusinessRuleError("The document is already archived.")
    document.archived_at = _now()
    document.archived_by = actor.id
    document.archive_reason = reason
    customer_photo_service.document_withdrawn(db, document, actor)
    notification_service.document_handled(db, document.id)
    _audit(db, "document_archived", document.id, actor, reason=reason)
    db.commit()
    return _detail(db, document, actor)


# ---------- checklists ----------


# Checklist states that count as done for ``complete`` (informational).
DONE_STATES = (ChecklistState.VERIFIED, ChecklistState.RECEIVED)


def _item_state(docs: list[Document], needs_check: bool = True) -> ChecklistState:
    statuses = {d.status for d in docs}
    if not needs_check:
        # Uploaded (in any live state, verified included) is enough.
        if statuses & set(_ACTIVE_STATES):
            return ChecklistState.RECEIVED
        return ChecklistState.REJECTED if statuses else ChecklistState.MISSING
    if DocumentStatus.VERIFIED.value in statuses:
        return ChecklistState.VERIFIED
    if statuses & set(_ACTIVE_STATES):
        return ChecklistState.PENDING
    if statuses:
        return ChecklistState.REJECTED
    return ChecklistState.MISSING


def _can_remove(document: Document, job_id: int, linked_jobs: list[int]) -> bool:
    """A document can be taken off a job, except the job's own upload that
    no other job uses: that one is replaced or rejected."""
    return document.job_id != job_id or any(j != job_id for j in linked_jobs)


def build_checklist(db: Session, job_id: int) -> ChecklistResponse:
    items = repo.checklist_items(db, job_id)
    by_item: dict[int, list[Document]] = {i.id: [] for i in items}
    linked = repo.documents_for_job_items(db, job_id)
    links = repo.links_for_documents(db, [d.id for _, d in linked])
    for item_id, doc in linked:
        by_item.setdefault(item_id, []).append(doc)
    reads = [
        ChecklistItemRead(
            id=i.id,
            document_type_id=i.document_type_id,
            document_type_code=i.document_type_code,
            document_type_name=i.document_type_name,
            sensitivity=i.sensitivity,
            is_required=i.is_required,
            allow_multiple=i.allow_multiple,
            # Frozen when the job was made (owner decision, 7 Dec 2026).
            needs_verification=i.needs_verification,
            state=_item_state(by_item[i.id], i.needs_verification),
            documents=[
                ChecklistDocument(
                    id=d.id,
                    filename=d.filename,
                    status=d.status,
                    current_version=d.current_version,
                    from_customer=d.job_id != job_id,
                    can_remove=_can_remove(d, job_id, links.get(d.id, [])),
                )
                for d in by_item[i.id]
            ],
        )
        for i in items
    ]
    required = [r for r in reads if r.is_required]
    # Done: verified, or received where no check is needed.
    done = [r for r in required if r.state in DONE_STATES]
    return ChecklistResponse(
        items=reads,
        required_total=len(required),
        required_verified=len(done),
        complete=len(required) == len(done),
    )


def get_checklist(db: Session, job_id: int, viewer: User) -> ChecklistResponse:
    if job_service.repo.get_job(db, job_id) is None:
        raise NotFoundError(job_service.JOB_NOT_FOUND)
    job_service.ensure_job_access(db, job_id, viewer)
    return build_checklist(db, job_id)


REUSE_NEEDS_VERIFIED = "Only verified documents can be reused."
CANNOT_REUSE = "This document cannot be reused."
STILL_NEEDS_CHECKING = (
    "This document still needs checking for another job, so it cannot be reused yet."
)


def _reusable_status(document: Document, item: JobChecklistItem) -> bool:
    """Whether the document's status allows reuse on the target item.

    Owner rules (7 Dec 2026): decided by the TARGET item's frozen value. An
    item that needs no check (passport photo) counts as received once a
    document is there, so any live status may be reused; a rejected
    document never. An item that needs checking: verified only. Archived
    and flagged documents are refused separately."""
    if item.needs_verification:
        return document.status == DocumentStatus.VERIFIED.value
    return document.status in _ACTIVE_STATES


def link_document(
    db: Session, job_id: int, item_id: int, document_id: int, actor: User
) -> ChecklistResponse:
    """Reuse a customer document for a job's checklist item. Decided by the
    TARGET item's frozen value: verified only if it needs checking; any live
    status if not, unless the document still needs checking for another job
    (then verified only)."""
    jobs = repo.lock_jobs(db, [job_id])
    if not jobs:
        raise NotFoundError(job_service.JOB_NOT_FOUND)
    job = jobs[0]
    job_service.ensure_job_access(db, job.id, actor)
    job_service.ensure_not_cancelled(job)
    ensure_no_closed_job([job], actor, "add")
    item = repo.get_checklist_item(db, item_id)
    if item is None or item.job_id != job.id:
        raise NotFoundError("Checklist item not found.")
    document = repo.get_document(db, document_id)
    if (
        document is None
        or document.customer_id != job.customer_id
        or not can_access(db, document, actor)
    ):
        raise NotFoundError(DOCUMENT_NOT_FOUND)
    document = repo.lock_document(db, document_id)
    if document.archived_at is not None:
        raise BusinessRuleError("An archived document cannot be used.")
    if not _reusable_status(document, item):
        raise BusinessRuleError(
            REUSE_NEEDS_VERIFIED if item.needs_verification else CANNOT_REUSE
        )
    if (
        not item.needs_verification
        and document.status != DocumentStatus.VERIFIED.value
        and document_needs_check(db, document)
    ):
        # Review S-1: an unchecked document another job still needs checked
        # is not shared with a no-check job, or that job's staff could be
        # left unable to fix it. Once verified it can be reused.
        raise BusinessRuleError(STILL_NEEDS_CHECKING)
    if document.reuse_blocked_at is not None:
        raise BusinessRuleError(
            "This document was flagged and cannot be used for new jobs: "
            f"{document.reuse_block_reason}"
        )
    if document.document_type_id != item.document_type_id:
        raise BusinessRuleError("The document type does not match the checklist item.")
    if repo.link_exists(db, job.id, document.id):
        raise ConflictError("This document is already used by the job.")
    if not item.allow_multiple and _occupied(db, item):
        raise ConflictError("This checklist item already has a document.")
    repo.add(
        db,
        JobDocument(
            job_id=job.id,
            document_id=document.id,
            checklist_item_id=item.id,
            linked_by=actor.id,
        ),
    )
    _audit(
        db,
        "document_linked",
        document.id,
        actor,
        job_id=job.id,
        checklist_item_id=item.id,
        status=document.status,
    )
    db.commit()
    return build_checklist(db, job.id)


def create_checklist(db: Session, job: Job, service_id: int) -> None:
    """Copy the service's active requirements onto a new job (caller commits)."""
    from app.repositories import catalogue_repository

    for req, doc_type in catalogue_repository.list_requirements(db, service_id, True):
        db.add(
            JobChecklistItem(
                job_id=job.id,
                document_type_id=doc_type.id,
                document_type_code=doc_type.code,
                document_type_name=doc_type.name,
                sensitivity=doc_type.sensitivity,
                ocr_fields=doc_type.ocr_fields,
                needs_verification=doc_type.needs_verification,
                is_required=req.is_required,
                allow_multiple=req.allow_multiple,
                sort_order=req.sort_order,
            )
        )
    db.flush()


# Kept with the customer but made for one piece of work, so an earlier one is
# never put on a new job by itself (staff can still pick it by hand).
ONE_TIME_CODES = frozenset(
    {"OTHER_DOCUMENT", "BILL", "RTO_FORMS", "AFFIDAVIT", "VEHICLE_INVOICE"}
)


# Belong to a date or a period, so one checked for earlier work may be out of
# date: these go on a job only while they still need their check.
DATED_CODES = frozenset(
    {"ADDRESS_PROOF", "INCOME_PROOF", "MEDICAL_CERT", "PREVIOUS_POLICY"}
)

# Papers of one vehicle, also when the type has no vehicle role set.
VEHICLE_CODES = frozenset({"RC", "INSURANCE_POLICY", "PUC", "PERMIT", "FITNESS", "TAX"})


def lock_saved_documents(
    db: Session, customer_id: int, service_id: int
) -> list[Document]:
    """The customer's saved documents a new job of this service may get, best
    first. Called before the job is added: whoever reads or checks a document
    locks it before its vehicle, and adding the job locks the vehicle."""
    from app.repositories import catalogue_repository

    type_ids = {
        doc_type.id
        for _, doc_type in catalogue_repository.list_requirements(db, service_id, True)
        if doc_type.code not in ONE_TIME_CODES
    }
    if not type_ids:
        return []
    return repo.lock_saved_documents(db, customer_id, type_ids, _ACTIVE_STATES)


def attach_saved_documents(
    db: Session, job: Job, saved: list[Document], actor: User | None
) -> None:
    """Owner request (23 Dec 2026): what the customer already gave is not
    asked for again. Each checklist item of a new job gets the customer's
    saved document of its type (``saved``, from ``lock_saved_documents``): a
    verified one if there is one, otherwise the newest, which still waits for
    its check. The caller commits.

    Left for staff: one-time papers (``ONE_TIME_CODES``), dated papers that
    were checked before (``DATED_CODES``) and vehicle papers that were not
    read as the job's own vehicle's."""
    if not saved:
        return
    items = [
        i
        for i in repo.checklist_items(db, job.id)
        if i.document_type_code not in ONE_TIME_CODES
    ]
    for item in items:
        doc_type = db.get(DocumentType, item.document_type_id)
        of_vehicle = canonical_type(item.document_type_code) in VEHICLE_CODES or (
            doc_type is not None and doc_type.vehicle_role is not None
        )
        for document in saved:
            if document.document_type_id != item.document_type_id:
                continue
            if of_vehicle and (
                job.vehicle_id is None
                or not repo.read_for_vehicle(db, document, job.vehicle_id)
            ):
                continue
            if (
                document.status == DocumentStatus.VERIFIED.value
                and item.document_type_code in DATED_CODES
            ):
                continue
            if document.status != DocumentStatus.VERIFIED.value and (
                repo.used_without_check(db, document.id)
                if item.needs_verification
                else document_needs_check(db, document)
            ):
                # Never one unchecked file for a job that needs it checked
                # and a job that does not (as in link_document, review S-1).
                continue
            repo.add(
                db,
                JobDocument(
                    job_id=job.id,
                    document_id=document.id,
                    checklist_item_id=item.id,
                    linked_by=actor.id if actor is not None else None,
                ),
            )
            audit_service.record(
                db,
                action="document_linked",
                entity_type="document",
                entity_id=document.id,
                user_id=actor.id if actor is not None else None,
                details={
                    "job_id": job.id,
                    "checklist_item_id": item.id,
                    "status": document.status,
                    "automatic": True,
                },
            )
            break


UPLOADED_FOR_THIS_JOB = (
    "This document was uploaded for this job, so it stays with it. Replace its "
    "file or reject it instead."
)


def unlink_document(
    db: Session, job_id: int, item_id: int, document_id: int, actor: User
) -> ChecklistResponse:
    """Take a document of the customer's saved documents (or one that other
    jobs use too) off this job, so another can be uploaded. The document itself, and other jobs
    using it, are not changed."""
    jobs = repo.lock_jobs(db, [job_id])
    if not jobs:
        raise NotFoundError(job_service.JOB_NOT_FOUND)
    job = jobs[0]
    job_service.ensure_job_access(db, job.id, actor)
    job_service.ensure_not_cancelled(job)
    ensure_no_closed_job([job], actor, "remove")
    item = repo.get_checklist_item(db, item_id)
    if item is None or item.job_id != job.id:
        raise NotFoundError("Checklist item not found.")
    document = repo.lock_document(db, document_id)
    if document is None or not repo.item_link_exists(db, job.id, document.id, item.id):
        raise NotFoundError(DOCUMENT_NOT_FOUND)
    linked_jobs = repo.links_for_documents(db, [document.id]).get(document.id, [])
    if not _can_remove(document, job.id, linked_jobs):
        raise BusinessRuleError(UPLOADED_FOR_THIS_JOB)
    repo.remove_item_link(db, job.id, document.id, item.id)
    _audit(
        db,
        "document_unlinked",
        document.id,
        actor,
        job_id=job.id,
        checklist_item_id=item.id,
    )
    db.commit()
    return build_checklist(db, job.id)
