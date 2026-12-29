"""Work notifications (Phase 5.1): tell the right person, once, when work
needs them.

- ``job_assigned``: someone else assigned you to a job.
- ``ocr_failed``: OCR could not read a document: told to the uploader if
  they can still check it, otherwise to the people on its open jobs.
- ``follow_up_due``: a pending job of yours has reached its follow-up time
  (client Phase 4); one per job and follow-up time. Also when its due date
  has passed and nobody wrote a remark on it; one per job and due date.
- ``task_failed`` (admins): background tasks of a type failed for good for
  a system reason (retries used up, timeouts, no handler; not expected
  outcomes such as an unreadable scan); one notification per type per
  hour, counting them.
- ``target_reached``, ``bonus_due`` (admins) and ``paid``: an employee
  completed the month's target of jobs, and was paid (25 Dec 2026); one per
  person and month, or per pay. (``bonus_given`` came before ``paid``.)

Each is created in the caller's transaction (never committed here), at
most once per person and event (``event_key``). When the work no longer
needs the person (unassigned, job closed, document reviewed)
the notification is settled: marked read, never deleted.

Messages hold what staff already see in the app (names, job numbers,
registration numbers), never document contents, identifiers or errors.
"""

from sqlalchemy import exists, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.models import (
    Customer,
    Document,
    DocumentType,
    Job,
    JobAssignment,
    JobDocument,
    Notification,
    User,
)
from app.repositories import document_repository
from app.schemas.job import FINAL_STATUSES

# Everything that asks a person to do something (not vehicle expiries,
# which follow the vehicle's responsible employee).
WORK_KINDS = (
    "job_assigned",
    "ocr_failed",
    "task_failed",
    "export_ready",
    "export_failed",
    "follow_up_due",
    "bonus_due",
)

TASK_LABELS = {
    "document_ocr": "document reading (OCR)",
    "report_export": "Excel export",
    "document_read_ocr": "new-customer document reading (OCR)",
    "customer_photo": "finding a customer's picture",
    "electricity_lookup": "getting electricity bills",
}


def _active(db: Session, user_id: int | None) -> User | None:
    user = db.get(User, user_id) if user_id else None
    return user if user is not None and user.is_active else None


def _insert(db: Session, user_id: int, kind: str, key: str, **values) -> None:
    db.execute(
        insert(Notification)
        .values(user_id=user_id, kind=kind, event_key=key, **values)
        .on_conflict_do_nothing(constraint="uq_notifications_event")
    )


def settle(db: Session, *, kinds: tuple[str, ...], user_id: int | None = None, **about):
    """Mark matching unread notifications read: the work no longer needs
    them. ``about``: job_id or document_id."""
    conditions = [Notification.kind.in_(kinds), Notification.read_at.is_(None)]
    if user_id is not None:
        conditions.append(Notification.user_id == user_id)
    for column, value in about.items():
        conditions.append(getattr(Notification, column) == value)
    db.execute(update(Notification).where(*conditions).values(read_at=func.now()))


# ---------- jobs ----------


def job_assigned(
    db: Session, job: Job, assignment_id: int, user_id: int, actor_id: int
):
    """Nobody is told about assigning themselves."""
    if user_id == actor_id or _active(db, user_id) is None:
        return
    customer = db.get(Customer, job.customer_id)
    _insert(
        db,
        user_id,
        "job_assigned",
        f"job_assigned:{assignment_id}",
        job_id=job.id,
        title=f"New job for you: {job.job_number}",
        body=f"{job.title} for {customer.name}.",
    )


def job_unassigned(db: Session, job_id: int, user_id: int) -> None:
    settle(db, kinds=("job_assigned", "follow_up_due"), user_id=user_id, job_id=job_id)
    _settle_ocr_nobody_can_act_on(db, _documents_of(db, job_id), user_id)


def job_closed(db: Session, job_id: int) -> None:
    """Call after the job's status became final."""
    db.flush()  # the checks below must see the new status
    settle(db, kinds=("job_assigned", "follow_up_due"), job_id=job_id)
    _settle_ocr_nobody_can_act_on(db, _documents_of(db, job_id))


def follow_up_answered(db: Session, job_id: int) -> None:
    """Someone added an update to the job: its earlier follow-up is done."""
    settle(db, kinds=("follow_up_due",), job_id=job_id)


def _ask_for_status(
    db: Session,
    job: Job,
    user_id: int,
    event_key: str,
    customer_name: str,
    title: str,
) -> bool:
    inserted = db.scalar(
        insert(Notification)
        .values(
            user_id=user_id,
            kind="follow_up_due",
            event_key=event_key,
            job_id=job.id,
            title=title,
            body=(
                f"{job.title} for {customer_name}. Add a remark: follow up "
                "again later, or end the service."
            ),
        )
        .on_conflict_do_nothing(constraint="uq_notifications_event")
        .returning(Notification.id)
    )
    return inserted is not None


def follow_up_due(
    db: Session, job: Job, user_id: int, event_key: str, customer_name: str
) -> bool:
    """Ask the job's person for its status. Returns whether it is new."""
    title = f"Follow-up due: what is the status of job {job.job_number}?"
    return _ask_for_status(db, job, user_id, event_key, customer_name, title)


def job_overdue(
    db: Session, job: Job, user_id: int, event_key: str, customer_name: str
) -> bool:
    """The due date has passed and nobody wrote anything about the job."""
    title = f"Overdue: job {job.job_number} was due on {job.due_date:%d-%m-%Y}"
    return _ask_for_status(db, job, user_id, event_key, customer_name, title)


def overdue_key(job_id: int | None) -> str:
    """How the event key of ``job_overdue`` starts (the due date follows)."""
    return "job_overdue:" if job_id is None else f"job_overdue:{job_id}:"


def due_date_changed(db: Session, job_id: int) -> None:
    """The job has another due date: it is not overdue for the old one."""
    db.execute(
        update(Notification)
        .where(
            Notification.job_id == job_id,
            Notification.event_key.startswith(overdue_key(job_id), autoescape=True),
            Notification.read_at.is_(None),
        )
        .values(read_at=func.now())
    )


def user_deactivated(db: Session, user_id: int) -> None:
    """They cannot act on anything now. Their vehicles' expiries go to the
    admins (``reminder_service.responsible_left``)."""
    settle(db, kinds=WORK_KINDS, user_id=user_id)


# ---------- documents ----------


def _documents_of(db: Session, job_id: int) -> list[int]:
    return list(
        db.scalars(select(JobDocument.document_id).where(JobDocument.job_id == job_id))
    )


def _open_job_of_document_for(user_id: int, document_id: int):
    return exists().where(
        JobDocument.document_id == document_id,
        Job.id == JobDocument.job_id,
        Job.status.not_in(FINAL_STATUSES),
        JobAssignment.job_id == Job.id,
        JobAssignment.user_id == user_id,
        JobAssignment.unassigned_at.is_(None),
    )


def _can_act_on(db: Session, user: User, document_id: int) -> bool:
    """Who may check a document by hand: an admin, or someone assigned to
    an open job that uses it (the same rule as reviewing it)."""
    if not user.is_active:
        return False
    if user.role == "admin":
        return True
    return bool(db.scalar(select(_open_job_of_document_for(user.id, document_id))))


def _who_can_act(db: Session, document_id: int, uploaded_by: int | None) -> list[int]:
    """The uploader, if they can still act on it; otherwise the people
    on the document's open jobs; otherwise nobody (it waits in the review
    queue, which admins see)."""
    uploader = _active(db, uploaded_by)
    if uploader is not None and _can_act_on(db, uploader, document_id):
        return [uploader.id]
    return list(
        db.scalars(
            select(User.id)
            .where(
                User.is_active.is_(True),
                _open_job_of_document_for(User.id, document_id),
            )
            .order_by(User.id)
        )
    )


def _settle_ocr_nobody_can_act_on(
    db: Session, document_ids: list[int], user_id: int | None = None
) -> None:
    """Failed readings of these documents, for people who can no longer
    act on them (job closed, taken off it)."""
    if not document_ids:
        return
    conditions = [
        Notification.kind == "ocr_failed",
        Notification.read_at.is_(None),
        Notification.document_id.in_(document_ids),
    ]
    if user_id is not None:
        conditions.append(Notification.user_id == user_id)
    for note in db.scalars(select(Notification).where(*conditions)).all():
        user = db.get(User, note.user_id)
        if not _can_act_on(db, user, note.document_id):
            note.read_at = func.now()
    db.flush()


def ocr_failed(
    db: Session,
    document: Document,
    version: int,
    uploaded_by: int | None,
    attempt: str = "",
):
    """Ask someone who can check the document by hand. ``attempt`` tells
    a later failure (after a retry) apart, so it is announced again.

    Nobody is asked when the document needs no check (review S-3): checking
    it by hand would be refused."""
    if not document_repository.needs_check_for(db, [document.id])[document.id]:
        return
    recipients = _who_can_act(db, document.id, uploaded_by)
    if not recipients:
        return
    doc_type = (
        db.get(DocumentType, document.document_type_id)
        if document.document_type_id
        else None
    )
    customer = db.get(Customer, document.customer_id)
    name = doc_type.name if doc_type else "A document"
    for user_id in recipients:
        _insert(
            db,
            user_id,
            "ocr_failed",
            f"ocr_failed:{document.id}:v{version}{attempt}",
            document_id=document.id,
            title=f"Could not read: {name} for {customer.name}",
            body=(
                "OCR could not read this document. Check the scan and enter "
                "the details by hand, or upload a clearer copy."
            ),
        )


def document_handled(db: Session, document_id: int) -> None:
    """Reviewed, replaced or archived: the OCR failure (or a screenshot
    that matched no vehicle) needs nobody now."""
    settle(
        db, kinds=("ocr_failed", "vehicle_reading_mismatch"), document_id=document_id
    )


def vehicle_reading_mismatch(
    db: Session,
    document: Document,
    version: int,
    uploaded_by: int | None,
    message: str,
    noun: str = "Screenshot",
) -> None:
    """A vehicle status screenshot (or another vehicle document, ``noun``)
    whose number matched no vehicle it may change (review S-1): its
    uploader is told, if they can still open the document. ``message`` says
    why, without another customer's details."""
    uploader = _active(db, uploaded_by)
    if uploader is None:
        return
    from app.services import document_service

    if not document_service.can_access(db, document, uploader):
        return
    customer = db.get(Customer, document.customer_id)
    _insert(
        db,
        uploader.id,
        "vehicle_reading_mismatch",
        f"vehicle_reading_mismatch:{document.id}:v{version}",
        document_id=document.id,
        title=f"{noun} matches no vehicle: {customer.name}",
        body=message,
    )


def vehicle_reading_matched(db: Session, document_id: int) -> None:
    """The screenshot was matched to its vehicle or resolved."""
    settle(db, kinds=("vehicle_reading_mismatch",), document_id=document_id)


# ---------- background tasks (admins) ----------


def _hour_bucket(db: Session) -> str:
    """The current hour in India, e.g. "2026-11-26 14:00"."""
    return db.scalar(
        select(
            func.to_char(
                func.timezone("Asia/Kolkata", func.now()), "YYYY-MM-DD HH24:00"
            )
        )
    )


def task_failed(db: Session, task_type: str) -> None:
    """Every active admin: one notification per task type per hour (in
    India), counting the failures; a new failure makes it unread again."""
    hour = _hour_bucket(db)
    label = TASK_LABELS.get(task_type, task_type.replace("_", " "))
    admins = db.scalars(
        # Same order in every transaction: concurrent failures never deadlock.
        select(User.id)
        .where(User.role == "admin", User.is_active.is_(True))
        .order_by(User.id)
    ).all()
    for admin_id in admins:
        count = db.scalar(
            insert(Notification)
            .values(
                user_id=admin_id,
                kind="task_failed",
                event_key=f"task_failed:{task_type}:{hour}",
                task_type=task_type,
                title="",
                body="",
            )
            .on_conflict_do_update(
                constraint="uq_notifications_event",
                set_={
                    "occurrences": Notification.occurrences + 1,
                    "read_at": None,
                    "created_at": func.now(),
                },
            )
            .returning(Notification.occurrences)
        )
        tasks = "task" if count == 1 else "tasks"
        db.execute(
            update(Notification)
            .where(
                Notification.user_id == admin_id,
                Notification.event_key == f"task_failed:{task_type}:{hour}",
            )
            .values(
                title=f"{count} {label} {tasks} failed",
                body=(
                    f"Since {hour[-5:]} IST, {count} {label} {tasks} failed after all "
                    "retries. Open Background tasks to see why and run them again."
                ),
            )
        )


# ---------- exports (Phase 5.2) ----------

_EXPORT_NAMES = {"vehicles": "vehicles", "jobs": "jobs"}


def export_ready(db: Session, export) -> None:
    user = _active(db, export.requested_by)
    if user is None:
        return
    until = db.scalar(
        select(
            func.to_char(func.timezone("Asia/Kolkata", export.expires_at), "HH24:MI")
        )
    )
    rows = "row" if export.row_count == 1 else "rows"
    _insert(
        db,
        user.id,
        "export_ready",
        f"export_ready:{export.id}",
        report_export_id=export.id,
        title=f"Your {_EXPORT_NAMES[export.kind]} export is ready",
        body=(
            f"{export.row_count} {rows}. Download it before {until} IST tomorrow; "
            "after that it is deleted."
        ),
    )


def export_failed(db: Session, export) -> None:
    user = _active(db, export.requested_by)
    if user is None:
        return
    _insert(
        db,
        user.id,
        "export_failed",
        f"export_failed:{export.id}",
        report_export_id=export.id,
        title=f"Your {_EXPORT_NAMES[export.kind]} export could not be made",
        body=export.failure_reason or "Ask for a new export.",
    )


def export_downloaded(db: Session, export_id: int) -> None:
    """Downloaded or expired: nothing left to do about it."""
    settle(db, kinds=("export_ready",), report_export_id=export_id)


# ---------- targets and pay (25 Dec 2026) ----------


def target_reached(
    db: Session,
    user: User,
    *,
    month: str,
    month_name: str,
    target: int,
    with_incentive: bool,
    admin_ids: list[int],
) -> None:
    """Once per person and month: well done to the employee, and to every
    admin that their additional incentive is due (when amounts are set). No
    amount is named: more jobs may still follow."""
    if user.is_active:
        _insert(
            db,
            user.id,
            "target_reached",
            f"target_reached:{month}",
            title=f"Target reached: {target} completed jobs in {month_name}",
            body="Well done! Your additional incentive comes with your pay."
            if with_incentive
            else "Well done!",
        )
    for admin_id in admin_ids:
        _insert(
            db,
            admin_id,
            "bonus_due",
            _bonus_due_key(user.id, month),
            title=f"{user.name} completed {target} jobs in {month_name}",
            body="Their additional incentive is added to their pay. "
            "Open Employees to see it."
            if with_incentive
            else "Open Employees to see their month.",
        )


def _bonus_due_key(user_id: int, month: str) -> str:
    return f"bonus_due:{user_id}:{month}"


def paid(
    db: Session,
    *,
    pay_id: int,
    user_id: int,
    month: str,
    month_name: str,
    total: str,
    parts: str,
    compliment: str | None,
    improvement: str | None,
) -> None:
    """Tell the employee; nothing is waiting for the admins any more."""
    settle(db, kinds=("bonus_due",), event_key=_bonus_due_key(user_id, month))
    if _active(db, user_id) is None:
        return
    body = [parts, compliment, f"To improve: {improvement}" if improvement else None]
    _insert(
        db,
        user_id,
        "paid",
        f"paid:{pay_id}",
        title=f"Your pay for {month_name}: {total}",
        body="\n".join(line for line in body if line),
    )


def pay_cancelled(db: Session, pay_id: int) -> None:
    """An admin undid it: the message no longer holds."""
    settle(db, kinds=("paid",), event_key=f"paid:{pay_id}")
    settle(db, kinds=("bonus_given",), event_key=f"bonus_given:{pay_id}")
