"""Customers' profile pictures (client change, 25 Dec 2026).

The picture is taken from the customer's own documents: the worker looks at
each one once (task ``customer_photo``) until the customer has a picture.
Staff can put another one in its place or remove it, and what staff did is
never changed by a document afterwards.

Which documents: the one the customer was created from, whatever it is; of
later ones only identity cards and passport-size photos, and only when no
other person's name was read on them (a transfer or a tenant verification
brings other people's cards too). Types without a name to read (a photo, a
passport) are taken as the customer's own; staff can change the picture.

A picture goes when its document turns out to be wrong: rejected, archived
or replaced by another file. The next document is then tried.

Access: a picture is part of the customer's details, so whoever may see the
customer may see it (permissions.md). It is stored encrypted. Changes are
audited; looking at it is not, as with the customer's name and address.
"""

import difflib
import io
import json
import re

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.core.storage import get_storage, seal, unseal
from app.models import (
    BackgroundTask,
    Customer,
    CustomerPhoto,
    Document,
    DocumentType,
    OcrResult,
    User,
)
from app.services import audit_service, task_queue
from app.services.errors import NotFoundError
from app.services.file_validation import FileTooLargeError
from app.services.integration import face_photo
from app.services.integration.ocr import OcrTemporaryError, OcrUnsupportedError
from app.services.integration.ocr_fields import canonical_type
from app.services.logo_image import MAX_LOGO_SIDE, decoded
from app.workers.registry import PermanentTaskError, TaskError, TaskInfo

TASK_TYPE = "customer_photo"
CONTENT_TYPE = "image/jpeg"
SIZE = 320  # px a side at most; never enlarged
JPEG_QUALITY = 85
MAX_BYTES = 10 * 1024 * 1024  # as documents: a phone's photo fits
MAX_PIXELS = 25_000_000  # as documents; the app sends phone photos smaller
DRAFT_SIDE = 1600
TOO_LARGE = "Pictures can be at most 10 MB."
TOO_MANY_PIXELS = (
    f"The picture is too large: at most {MAX_LOGO_SIDE} px a side and "
    f"{MAX_PIXELS // 1_000_000} million pixels."
)
CUSTOMER_NOT_FOUND = "Customer not found."
NO_PHOTO = "This customer has no picture."

# Types (canonical codes) that show the person they belong to.
PERSON_TYPES = (
    "PHOTO",
    "AADHAAR",
    "PASSPORT",
    "DRIVING_LICENCE",
    "VOTER_ID",
    "PAN",
    "LEARNER_LICENCE",
)
SWEEP_LIMIT = 50


def _context(customer_id: int) -> str:
    return f"customer_photo:{customer_id}"


def idempotency_key(document_id: int, version: int) -> str:
    return f"{TASK_TYPE}:{document_id}:v{version}"


# ---------- reading ----------


def versions(db: Session, customer_ids: list[int]) -> dict[int, int]:
    """{customer id: photo_version} for the customers with a picture."""
    if not customer_ids:
        return {}
    rows = db.execute(
        select(CustomerPhoto.customer_id, CustomerPhoto.id).where(
            CustomerPhoto.customer_id.in_(customer_ids),
            CustomerPhoto.source != "removed",
        )
    )
    return {row.customer_id: row.id for row in rows}


def get_photo(db: Session, customer_id: int) -> tuple[int, bytes]:
    """(photo_version, JPEG bytes)."""
    photo = db.scalar(
        select(CustomerPhoto).where(CustomerPhoto.customer_id == customer_id)
    )
    if photo is None or photo.image_sealed is None:
        raise NotFoundError(NO_PHOTO)
    return photo.id, unseal(photo.image_sealed, _context(customer_id))


# ---------- changing ----------


def _jpeg(image) -> bytes:
    """A new small JPEG from bare pixels: no EXIF, GPS, ICC or text."""
    from PIL import Image

    image.thumbnail((SIZE, SIZE), Image.Resampling.LANCZOS)
    clean = Image.frombytes("RGB", image.size, image.tobytes())
    out = io.BytesIO()
    clean.save(out, format="JPEG", quality=JPEG_QUALITY, optimize=True)
    return out.getvalue()


def prepare_upload(data: bytes) -> bytes:
    """A picture chosen by staff, checked and cut to a square around the
    face. Not an image, or too large: 422 or 413."""
    from app.services.integration.ocr_local import on_white

    if len(data) > MAX_BYTES:
        raise FileTooLargeError(TOO_LARGE)
    with decoded(
        data,
        max_pixels=MAX_PIXELS,
        draft_side=DRAFT_SIDE,
        too_many=TOO_MANY_PIXELS,
    ) as image:
        image.thumbnail((DRAFT_SIDE, DRAFT_SIDE))
        return _jpeg(face_photo.from_picture(on_white(image)))


def _lock_customer(db: Session, customer_id: int) -> Customer:
    """One change of a customer's picture at a time. Does not get in the way
    of new jobs or documents of the customer."""
    customer = db.scalar(
        select(Customer)
        .where(Customer.id == customer_id)
        .with_for_update(key_share=True)
    )
    if customer is None:
        raise NotFoundError(CUSTOMER_NOT_FOUND)
    return customer


def _current(db: Session, customer_id: int) -> CustomerPhoto | None:
    return db.scalar(
        select(CustomerPhoto)
        .where(CustomerPhoto.customer_id == customer_id)
        .execution_options(populate_existing=True)
    )


def _replace(db: Session, customer_id: int, **values) -> CustomerPhoto:
    """A new row (a new photo_version) instead of the one there is."""
    current = _current(db, customer_id)
    if current is not None:
        db.delete(current)
        db.flush()
    photo = CustomerPhoto(customer_id=customer_id, **values)
    db.add(photo)
    db.flush()
    return photo


def _audit(db: Session, action: str, customer_id: int, actor_id: int | None, **details):
    audit_service.record(
        db,
        action=action,
        entity_type="customer",
        entity_id=customer_id,
        user_id=actor_id,
        details=details or None,
    )


def set_photo(db: Session, customer_id: int, image: bytes, actor: User) -> None:
    """``image``: from ``prepare_upload``."""
    _lock_customer(db, customer_id)
    _replace(
        db,
        customer_id,
        source="upload",
        image_sealed=seal(image, _context(customer_id)),
        set_by=actor.id,
    )
    _audit(db, "customer_photo_set", customer_id, actor.id, source="upload")
    db.commit()


def remove_photo(db: Session, customer_id: int, actor: User) -> None:
    """The person logo again. Also stops a document from giving a picture
    later: staff removed it for a reason. They can still add one."""
    _lock_customer(db, customer_id)
    current = _current(db, customer_id)
    if current is None or current.source == "removed":
        raise NotFoundError(NO_PHOTO)
    source = current.source
    _replace(db, customer_id, source="removed", set_by=actor.id)
    _audit(db, "customer_photo_removed", customer_id, actor.id, source=source)
    db.commit()


def document_withdrawn(db: Session, document: Document, actor: User) -> None:
    """The document was rejected, archived or got another file: a picture
    taken from it goes. The caller holds the document's lock and commits."""
    photo = db.scalar(
        select(CustomerPhoto).where(CustomerPhoto.document_id == document.id)
    )
    if photo is None:
        return
    _lock_customer(db, document.customer_id)
    photo = _current(db, document.customer_id)
    if photo is None or photo.document_id != document.id:
        return
    db.delete(photo)
    db.flush()
    _audit(
        db,
        "customer_photo_removed",
        document.customer_id,
        actor.id,
        source="document",
        document_id=document.id,
    )


# ---------- from documents ----------


def _waiting(db: Session):
    """Condition (Document joined with Customer): a document still to be
    looked at, of a customer whose picture nobody has settled."""
    types = db.execute(
        select(DocumentType.id, DocumentType.code, DocumentType.vehicle_role)
    ).all()
    vehicle = [t.id for t in types if t.vehicle_role is not None]
    person = [
        t.id
        for t in types
        if t.vehicle_role is None and canonical_type(t.code) in PERSON_TYPES
    ]
    return and_(
        Document.archived_at.is_(None),
        Document.reuse_blocked_at.is_(None),
        Document.status != "rejected",
        Document.photo_checked_version.is_distinct_from(Document.current_version),
        or_(
            Document.document_type_id.in_(person),
            and_(
                _created_with_customer(),
                or_(
                    Document.document_type_id.is_(None),
                    Document.document_type_id.not_in(vehicle),
                ),
            ),
        ),
        Document.customer_id.not_in(select(CustomerPhoto.customer_id)),
    )


def _created_with_customer():
    """The document the customer was created from: both rows were made in
    one transaction, so PostgreSQL gave them the same time."""
    return and_(Document.created_at == Customer.created_at, Document.job_id.is_(None))


def is_pending(db: Session, customer_id: int) -> bool:
    """A document of this customer may still give a picture shortly."""
    found = db.scalar(
        select(Document.id)
        .join(Customer, Customer.id == Document.customer_id)
        .where(Document.customer_id == customer_id, _waiting(db))
        .limit(1)
    )
    return found is not None


def queue_waiting(db: Session, document_id: int | None = None) -> int:
    """Queue documents still to be looked at, once per file. Run by every
    worker on each loop, so it also covers documents from before this
    existed; and for one document right after its customer was created. A
    document being read by OCR waits, as its name may be needed."""
    stmt = (
        select(Document.id, Document.current_version, DocumentType.code)
        .join(Customer, Customer.id == Document.customer_id)
        .outerjoin(DocumentType, DocumentType.id == Document.document_type_id)
        .where(_waiting(db), Document.status != "processing")
        .order_by(Document.id)
        .limit(SWEEP_LIMIT)
    )
    if document_id is not None:
        stmt = stmt.where(Document.id == document_id)
    rows = db.execute(stmt).all()

    def best_first(row):
        code = canonical_type(row.code)
        order = PERSON_TYPES.index(code) if code in PERSON_TYPES else len(PERSON_TYPES)
        return order, row.id

    queued = 0
    for row in sorted(rows, key=best_first):
        key = first_key = idempotency_key(row.id, row.current_version)
        while True:
            task_id, created = task_queue.enqueue(
                db,
                TASK_TYPE,
                key,
                {"document_id": row.id, "version": row.current_version},
            )
            if created:
                queued += 1
                break
            task = db.get(BackgroundTask, task_id)
            if task.status in ("queued", "running"):
                break
            if task.status == "succeeded" and "skipped" in (task.result or {}):
                # Passed over then (another document had given a picture,
                # or the name was still wrong): a new look.
                key = f"{first_key}:after{task_id}"
                continue
            # Looked at, but not noted (e.g. its failure hook was missed).
            mark_checked(db, row.id, row.current_version)
            break
    return queued


def _lock_document(db: Session, document_id: int) -> Document | None:
    return db.scalar(
        select(Document)
        .where(Document.id == document_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def mark_checked(db: Session, document_id: int, version: int) -> None:
    document = _lock_document(db, document_id)
    if document is not None and document.current_version == version:
        document.photo_checked_version = version


def name_confirmed(document: Document) -> None:
    """Staff confirmed what was read on the document. If it was passed over
    for its name, the corrected name may be the customer's: look again."""
    document.photo_checked_version = None


_TITLES = {"mr", "mrs", "ms", "miss", "shri", "smt", "kumari", "dr", "late"}


def _words(name: str) -> list[str]:
    words = re.findall(r"[a-z]+", name.lower())
    return [w for w in words if w not in _TITLES]


def same_name(one: str, other: str) -> bool:
    """Could both be one person's name? The first names must be the same
    (Ramesh and Rajesh are brothers, not a reading mistake) and one more
    word must agree, when both have more; or the same words in another
    order or without spaces."""
    a, b = _words(one), _words(other)
    if not a or not b:
        return False
    if sorted(a) == sorted(b) or "".join(a) == "".join(b):
        return True

    def alike(x: str, y: str) -> bool:
        if len(x) == 1 or len(y) == 1:
            return x[0] == y[0]  # an initial
        return difflib.SequenceMatcher(None, x, y).ratio() >= 0.8

    if len(a[0]) < 2 or a[0] != b[0]:
        return False
    return len(a) == 1 or len(b) == 1 or any(alike(x, y) for x in a[1:] for y in b[1:])


def _belongs_to_customer(db: Session, document: Document, customer: Customer) -> bool:
    if document.created_at == customer.created_at and document.job_id is None:
        return True  # the customer was created from it
    result = db.scalar(
        select(OcrResult).where(
            OcrResult.document_id == document.id,
            OcrResult.document_version == document.current_version,
        )
    )
    doc_type = db.get(DocumentType, document.document_type_id)
    if not any(f["key"] == "name" for f in doc_type.ocr_fields or []):
        return True  # no name is read from this type (a photo, a passport)
    name = _name_read(document, result) if result is not None else None
    return name is not None and same_name(customer.name, name)


def _name_read(document: Document, result: OcrResult) -> str | None:
    """The name a person confirmed, or else the one OCR read."""
    from app.workers.ocr_handler import sealed_context

    def values(blob: bytes | None, part: str) -> dict:
        if not blob:
            return {}
        context = sealed_context(document.id, document.current_version, part)
        return json.loads(unseal(blob, context))

    read = values(result.extraction_sealed, "extraction").get("fields", {})
    return values(result.review_sealed, "review").get("name") or read.get("name")


def run_customer_photo(db: Session, info: TaskInfo) -> dict:
    """The task: look at one document. Nothing is locked while the picture is
    searched; then everything is checked again before it is saved."""
    document_id = int(info.payload["document_id"])
    version = int(info.payload["version"])
    document = db.scalar(
        select(Document)
        .join(Customer, Customer.id == Document.customer_id)
        .where(
            Document.id == document_id,
            Document.current_version == version,
            _waiting(db),
        )
    )
    if document is None:
        return {"skipped": "not needed"}
    if not _belongs_to_customer(db, document, db.get(Customer, document.customer_id)):
        mark_checked(db, document_id, version)
        return {"skipped": "another name"}
    found = _find(
        get_storage().load(document.storage_key),
        document.content_type or "",
        info.timeout_seconds - 10,
    )
    if found is None:
        mark_checked(db, document_id, version)
        return {"document_id": document_id, "found": False}

    # Lock order as everywhere: the document, then the customer.
    document = _lock_document(db, document_id)
    _lock_customer(db, document.customer_id)
    if (
        document.current_version != version
        or document.archived_at is not None
        or document.reuse_blocked_at is not None
        or document.status == "rejected"
        or _current(db, document.customer_id) is not None
    ):
        return {"skipped": "changed"}
    document.photo_checked_version = version
    _replace(
        db,
        document.customer_id,
        source="document",
        document_id=document_id,
        document_version=version,
        image_sealed=seal(found, _context(document.customer_id)),
    )
    _audit(
        db,
        "customer_photo_set",
        document.customer_id,
        None,
        source="document",
        document_id=document_id,
    )
    return {"document_id": document_id, "found": True}


def _find(data: bytes, content_type: str, timeout_seconds: float) -> bytes | None:
    from app.services.integration import ocr_local

    try:
        pages = ocr_local.read_pages(data, content_type, timeout_seconds)
    except OcrTemporaryError:
        raise TaskError("Another document is being read. Retrying.") from None
    except OcrUnsupportedError:
        return None  # e.g. a password-protected PDF
    try:
        image = face_photo.from_document(pages)
    except face_photo.FaceModelError as exc:
        raise PermanentTaskError(str(exc)) from None
    return None if image is None else _jpeg(image)


def on_failed(db: Session, info: TaskInfo, error: str) -> None:
    mark_checked(db, int(info.payload["document_id"]), int(info.payload["version"]))
