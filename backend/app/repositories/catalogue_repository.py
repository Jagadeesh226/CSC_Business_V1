from sqlalchemy import ColumnElement, Row, Select, Subquery, delete, func, select
from sqlalchemy.orm import Session

from app.models import (
    CatalogueImage,
    DocumentType,
    Job,
    Service,
    ServiceCategory,
    ServiceDocumentRequirement,
)
from app.schemas.catalogue import RECENT_JOB_DAYS


def get(db: Session, model, obj_id: int):
    return db.get(model, obj_id)


def add(db: Session, obj):
    db.add(obj)
    db.flush()
    return obj


def code_taken(db: Session, model, code: str, exclude_id: int | None = None) -> bool:
    stmt = select(model.id).where(model.code == code)
    if exclude_id is not None:
        stmt = stmt.where(model.id != exclude_id)
    return db.scalar(stmt) is not None


def name_taken(db: Session, model, name: str, exclude_id: int | None = None) -> bool:
    stmt = select(model.id).where(func.lower(model.name) == name.lower())
    if exclude_id is not None:
        stmt = stmt.where(model.id != exclude_id)
    return db.scalar(stmt) is not None


def _recent_since():
    return func.now() - func.make_interval(0, 0, 0, RECENT_JOB_DAYS)


def service_job_counts() -> Subquery:
    """Per service: jobs created in the last 90 days, cancelled not counted.

    Centre-wide on purpose (the same rule the owner chose for customer
    visit counts): it ranks how much the office uses a service, whoever
    served the customer. Uses the jobs(service_id, created_at) index."""
    return (
        select(Job.service_id.label("service_id"), func.count(Job.id).label("n"))
        .where(
            Job.service_id.is_not(None),
            Job.status != "cancelled",
            Job.created_at >= _recent_since(),
        )
        .group_by(Job.service_id)
        .subquery("service_jobs")
    )


def category_job_counts() -> Subquery:
    """Per category: the sum of its ACTIVE services' recent job counts.

    Owner decision (13 Dec 2026, review N-3): a service no longer offered
    does not lift its department in "most used first"."""
    per_service = service_job_counts()
    return (
        select(
            Service.category_id.label("category_id"),
            func.sum(per_service.c.n).label("n"),
        )
        .join(per_service, per_service.c.service_id == Service.id)
        .where(Service.is_active.is_(True))
        .group_by(Service.category_id)
        .subquery("category_jobs")
    )


CategoryRow = Row[tuple[ServiceCategory, int | None, int]]


def _categories() -> tuple[Select, ColumnElement]:
    counts = category_job_counts()
    recent = func.coalesce(counts.c.n, 0)
    stmt = (
        select(
            ServiceCategory,
            CatalogueImage.id.label("logo_version"),
            recent.label("recent_job_count"),
        )
        .outerjoin(CatalogueImage, CatalogueImage.category_id == ServiceCategory.id)
        .outerjoin(counts, counts.c.category_id == ServiceCategory.id)
    )
    return stmt, recent


def list_categories(
    db: Session,
    active: bool | None,
    tab: str | None = None,
    popular: bool = False,
) -> list[CategoryRow]:
    stmt, recent = _categories()
    if popular:
        stmt = stmt.order_by(
            recent.desc(),
            ServiceCategory.sort_order,
            ServiceCategory.name,
            ServiceCategory.id,
        )
    else:
        stmt = stmt.order_by(ServiceCategory.sort_order, ServiceCategory.name)
    if active is not None:
        stmt = stmt.where(ServiceCategory.is_active.is_(active))
    if tab is not None:
        stmt = stmt.where(ServiceCategory.tab == tab)
    return list(db.execute(stmt).all())


def get_category_row(db: Session, category_id: int) -> CategoryRow | None:
    stmt, _ = _categories()
    return db.execute(stmt.where(ServiceCategory.id == category_id)).first()


ServiceRow = Row[tuple[Service, ServiceCategory, int | None, int]]


def _services() -> tuple[Select, ColumnElement]:
    counts = service_job_counts()
    recent = func.coalesce(counts.c.n, 0)
    stmt = (
        select(
            Service,
            ServiceCategory,
            CatalogueImage.id.label("logo_version"),
            recent.label("recent_job_count"),
        )
        .join(ServiceCategory, Service.category_id == ServiceCategory.id)
        .outerjoin(CatalogueImage, CatalogueImage.service_id == Service.id)
        .outerjoin(counts, counts.c.service_id == Service.id)
    )
    return stmt, recent


def list_services(
    db: Session,
    active: bool | None,
    category_id: int | None,
    tab: str | None = None,
    popular: bool = False,
) -> list[ServiceRow]:
    stmt, recent = _services()
    if popular:
        stmt = stmt.order_by(
            recent.desc(), Service.sort_order, Service.name, Service.id
        )
    else:
        stmt = stmt.order_by(
            ServiceCategory.sort_order,
            ServiceCategory.name,
            Service.sort_order,
            Service.name,
        )
    if active is not None:
        # "Active" for the dropdown means the service and its category.
        stmt = stmt.where(Service.is_active.is_(active))
        if active:
            stmt = stmt.where(ServiceCategory.is_active.is_(True))
    if category_id is not None:
        stmt = stmt.where(Service.category_id == category_id)
    if tab is not None:
        stmt = stmt.where(ServiceCategory.tab == tab)
    return list(db.execute(stmt).all())


def get_service_row(db: Session, service_id: int) -> ServiceRow | None:
    stmt, _ = _services()
    return db.execute(stmt.where(Service.id == service_id)).first()


# ---------- logos ----------


def _logo_owner(owner_column: str, owner_id: int) -> ColumnElement[bool]:
    return getattr(CatalogueImage, owner_column) == owner_id


def get_logo(db: Session, owner_column: str, owner_id: int) -> CatalogueImage | None:
    """owner_column: 'category_id' or 'service_id'."""
    return db.scalar(select(CatalogueImage).where(_logo_owner(owner_column, owner_id)))


def delete_logo(db: Session, owner_column: str, owner_id: int) -> int:
    """Remove the owner's logo, if any; returns the old logo_version or 0.

    A plain DELETE (not an ORM delete), so two uploads at the same time do
    not fail here; the second one's insert then meets the unique key."""
    removed = db.scalar(
        delete(CatalogueImage)
        .where(_logo_owner(owner_column, owner_id))
        .returning(CatalogueImage.id)
    )
    return removed or 0


def list_document_types(db: Session, active: bool | None) -> list[DocumentType]:
    stmt = select(DocumentType).order_by(DocumentType.sort_order, DocumentType.name)
    if active is not None:
        stmt = stmt.where(DocumentType.is_active.is_(active))
    return list(db.scalars(stmt))


RequirementRow = Row[tuple[ServiceDocumentRequirement, DocumentType]]


def list_requirements(
    db: Session, service_id: int, active: bool | None
) -> list[RequirementRow]:
    stmt = (
        select(ServiceDocumentRequirement, DocumentType)
        .join(
            DocumentType, ServiceDocumentRequirement.document_type_id == DocumentType.id
        )
        .where(ServiceDocumentRequirement.service_id == service_id)
        .order_by(ServiceDocumentRequirement.sort_order, ServiceDocumentRequirement.id)
    )
    if active:
        # A retired document type is never an active requirement.
        stmt = stmt.where(
            ServiceDocumentRequirement.is_active.is_(True),
            DocumentType.is_active.is_(True),
        )
    elif active is False:
        stmt = stmt.where(
            (ServiceDocumentRequirement.is_active.is_(False))
            | (DocumentType.is_active.is_(False))
        )
    return list(db.execute(stmt).all())


def requirement_exists(db: Session, service_id: int, document_type_id: int) -> bool:
    return (
        db.scalar(
            select(ServiceDocumentRequirement.id).where(
                ServiceDocumentRequirement.service_id == service_id,
                ServiceDocumentRequirement.document_type_id == document_type_id,
            )
        )
        is not None
    )
