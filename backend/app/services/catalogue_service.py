from sqlalchemy import exists, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import (
    CatalogueImage,
    Document,
    DocumentType,
    DocumentVersion,
    Service,
    ServiceCategory,
    ServiceDocumentRequirement,
    User,
)
from app.repositories import catalogue_repository as repo
from app.schemas.catalogue import (
    CatalogueSort,
    CategoryCreate,
    CategoryRead,
    CategoryRef,
    CategoryTab,
    CategoryUpdate,
    DocumentTypeCreate,
    DocumentTypeRead,
    DocumentTypeRef,
    DocumentTypeUpdate,
    RequirementCreate,
    RequirementRead,
    RequirementUpdate,
    ServiceCreate,
    ServiceFeeType,
    ServiceRead,
    ServiceUpdate,
    check_needs_verification,
    check_vehicle_role,
)
from app.services import audit_service
from app.services.errors import BusinessRuleError, ConflictError, NotFoundError
from app.services.logo_image import Logo

JOB_SERVICE_NAME_MAX = 200  # jobs.service_name and jobs.title

# Everyone signed in can read the catalogue (it feeds the New Job dropdowns);
# only admins change it (enforced by the routes). Changing the catalogue never
# alters existing jobs: job checklists are copied from it when a job is made.


def _audit(
    db: Session,
    action: str,
    entity_type: str,
    entity_id: int,
    actor: User,
    fields: list[str] | None = None,
    extra: dict | None = None,
) -> None:
    details = dict(extra or {})
    if fields:
        details["fields"] = fields
    audit_service.record(
        db,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        user_id=actor.id,
        details=details or None,
    )


def _constraint(exc: IntegrityError) -> str | None:
    return getattr(getattr(exc.orig, "diag", None), "constraint_name", None)


def _commit_unique(db: Session, message: str) -> None:
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise ConflictError(message) from None


def _add_unique(db: Session, obj, message: str):
    """Insert ``obj``; a concurrent duplicate becomes 409, not 500."""
    try:
        return repo.add(db, obj)
    except IntegrityError:
        db.rollback()
        raise ConflictError(message) from None


def _apply(obj, changes: dict) -> list[str]:
    changed = sorted(k for k, v in changes.items() if getattr(obj, k) != v)
    for field in changed:
        setattr(obj, field, changes[field])
    return changed


# ---------- categories ----------


def _category_read(
    category: ServiceCategory, logo_version: int | None, recent_job_count: int
) -> CategoryRead:
    return CategoryRead(
        id=category.id,
        name=category.name,
        code=category.code,
        description=category.description,
        is_active=category.is_active,
        sort_order=category.sort_order,
        tab=category.tab,
        logo_version=logo_version,
        recent_job_count=int(recent_job_count),
    )


def list_categories(
    db: Session,
    active: bool | None,
    tab: CategoryTab | None = None,
    sort: CatalogueSort = CatalogueSort.DEFAULT,
) -> list[CategoryRead]:
    rows = repo.list_categories(
        db,
        active,
        tab=tab.value if tab else None,
        popular=sort == CatalogueSort.POPULAR,
    )
    return [_category_read(*row) for row in rows]


def get_category(db: Session, category_id: int) -> CategoryRead:
    row = repo.get_category_row(db, category_id)
    if row is None:
        raise NotFoundError("Category not found.")
    return _category_read(*row)


def create_category(db: Session, data: CategoryCreate, actor: User) -> CategoryRead:
    if repo.code_taken(db, ServiceCategory, data.code):
        raise ConflictError("A category with this code already exists.")
    if repo.name_taken(db, ServiceCategory, data.name):
        raise ConflictError("A category with this name already exists.")
    category = _add_unique(
        db,
        ServiceCategory(**data.model_dump(mode="json")),
        "A category with this code or name already exists.",
    )
    _audit(db, "service_category_created", "service_category", category.id, actor)
    _commit_unique(db, "A category with this code or name already exists.")
    return get_category(db, category.id)


def update_category(
    db: Session, category_id: int, data: CategoryUpdate, actor: User
) -> CategoryRead:
    category = repo.get(db, ServiceCategory, category_id)
    if category is None:
        raise NotFoundError("Category not found.")
    changes = data.model_dump(mode="json", exclude_unset=True)
    if "name" in changes and repo.name_taken(
        db, ServiceCategory, changes["name"], exclude_id=category.id
    ):
        raise ConflictError("A category with this name already exists.")
    changed = _apply(category, changes)
    if changed:
        _audit(
            db,
            "service_category_updated",
            "service_category",
            category.id,
            actor,
            changed,
        )
    _commit_unique(db, "A category with this name already exists.")
    return get_category(db, category.id)


# ---------- services ----------


def _service_read(
    service: Service,
    category: ServiceCategory,
    logo_version: int | None,
    recent_job_count: int,
) -> ServiceRead:
    return ServiceRead(
        id=service.id,
        category=CategoryRef.model_validate(category),
        name=service.name,
        code=service.code,
        description=service.description,
        fee_type=service.fee_type,
        default_service_fee=service.default_service_fee,
        requires_vehicle=service.requires_vehicle,
        is_active=service.is_active,
        sort_order=service.sort_order,
        types=service.types,
        logo_version=logo_version,
        recent_job_count=int(recent_job_count),
    )


def list_services(
    db: Session,
    active: bool | None,
    category_id: int | None,
    tab: CategoryTab | None = None,
    sort: CatalogueSort = CatalogueSort.DEFAULT,
) -> list[ServiceRead]:
    rows = repo.list_services(
        db,
        active,
        category_id,
        tab=tab.value if tab else None,
        popular=sort == CatalogueSort.POPULAR,
    )
    return [_service_read(*row) for row in rows]


def get_service(db: Session, service_id: int) -> ServiceRead:
    row = repo.get_service_row(db, service_id)
    if row is None:
        raise NotFoundError("Service not found.")
    return _service_read(*row)


def _check_category(db: Session, category_id: int) -> None:
    category = repo.get(db, ServiceCategory, category_id)
    if category is None:
        raise NotFoundError("Category not found.")
    if not category.is_active:
        raise BusinessRuleError("Services cannot be added to an inactive category.")


def _check_full_names(name: str, types: list[dict]) -> None:
    """A job keeps "<service>/<type>" (and "/<option>" for a type with choices
    inside it) as its service name and title."""
    longest = max(
        (
            len("/".join([t["name"], option] if option else [t["name"]]))
            for t in types
            for option in (t.get("options") or [""])
        ),
        default=0,
    )
    if longest and len(name) + 1 + longest > JOB_SERVICE_NAME_MAX:
        raise BusinessRuleError(
            "The service name together with a type can have at most "
            f"{JOB_SERVICE_NAME_MAX} characters."
        )


def create_service(db: Session, data: ServiceCreate, actor: User) -> ServiceRead:
    _check_category(db, data.category_id)
    if repo.code_taken(db, Service, data.code):
        raise ConflictError("A service with this code already exists.")
    # Names are unique regardless of letter case; inactive services keep
    # their name (reactivate the old service instead of making a twin).
    if repo.name_taken(db, Service, data.name):
        raise ConflictError("A service with this name already exists.")
    values = data.model_dump()
    values["fee_type"] = data.fee_type.value
    _check_full_names(data.name, values["types"])
    service = _add_unique(
        db, Service(**values), "A service with this code or name already exists."
    )
    _audit(db, "service_created", "service", service.id, actor)
    _commit_unique(db, "A service with this code or name already exists.")
    return get_service(db, service.id)


def update_service(
    db: Session, service_id: int, data: ServiceUpdate, actor: User
) -> ServiceRead:
    service = repo.get(db, Service, service_id)
    if service is None:
        raise NotFoundError("Service not found.")
    changes = data.model_dump(exclude_unset=True)
    if "name" in changes and repo.name_taken(
        db, Service, changes["name"], exclude_id=service.id
    ):
        raise ConflictError("A service with this name already exists.")
    if "category_id" in changes and changes["category_id"] != service.category_id:
        _check_category(db, changes["category_id"])
    if "fee_type" in changes:
        changes["fee_type"] = changes["fee_type"].value
    if data.types is not None:
        changes["types"] = [t.model_dump() for t in data.types]
    _check_full_names(
        changes.get("name", service.name), changes.get("types", service.types)
    )
    becomes_active = changes.get("is_active", service.is_active)
    category = repo.get(
        db, ServiceCategory, changes.get("category_id", service.category_id)
    )
    if becomes_active and (category is None or not category.is_active):
        raise BusinessRuleError(
            "A service cannot be active in an inactive category. "
            "Reactivate the category first."
        )
    fee_type = changes.get("fee_type", service.fee_type)
    fee = changes.get("default_service_fee", service.default_service_fee)
    if fee_type == ServiceFeeType.FIXED.value and fee is None:
        raise BusinessRuleError("A fixed-fee service needs a default_service_fee.")
    changed = _apply(service, changes)
    if changed:
        _audit(db, "service_updated", "service", service.id, actor, changed)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        # Only a racing rename is a name clash; other violations stay errors.
        if _constraint(exc) == "uq_services_name_lower":
            raise ConflictError("A service with this name already exists.") from None
        raise
    return get_service(db, service_id)


# ---------- document types ----------


def list_document_types(db: Session, active: bool | None) -> list[DocumentTypeRead]:
    return [
        DocumentTypeRead.model_validate(t) for t in repo.list_document_types(db, active)
    ]


def create_document_type(
    db: Session, data: DocumentTypeCreate, actor: User
) -> DocumentTypeRead:
    if repo.code_taken(db, DocumentType, data.code):
        raise ConflictError("A document type with this code already exists.")
    values = data.model_dump(mode="json")
    doc_type = _add_unique(
        db, DocumentType(**values), "A document type with this code already exists."
    )
    _audit(db, "document_type_created", "document_type", doc_type.id, actor)
    _commit_unique(db, "A document type with this code already exists.")
    return DocumentTypeRead.model_validate(doc_type)


SCREENSHOT_ROLE = "vehicle_status_screenshot"
IMAGE_TYPES = ("image/png", "image/jpeg")


def _has_non_images(db: Session, type_id: int) -> bool:
    """Any version of any document of this type (archived ones too) that is
    not a PNG or JPEG image."""
    return bool(
        db.scalar(
            select(
                exists().where(
                    Document.document_type_id == type_id,
                    DocumentVersion.document_id == Document.id,
                    DocumentVersion.content_type.not_in(IMAGE_TYPES),
                )
            )
        )
    )


def update_document_type(
    db: Session, type_id: int, data: DocumentTypeUpdate, actor: User
) -> DocumentTypeRead:
    doc_type = repo.get(db, DocumentType, type_id)
    if doc_type is None:
        raise NotFoundError("Document type not found.")
    changes = data.model_dump(mode="json", exclude_unset=True)
    role = changes.get("vehicle_role", doc_type.vehicle_role)
    fields = changes.get("ocr_fields", doc_type.ocr_fields)
    try:
        check_vehicle_role(role, fields)
        check_needs_verification(
            changes.get("needs_verification", doc_type.needs_verification),
            role,
            fields,
        )
    except ValueError as exc:
        raise BusinessRuleError(str(exc)) from None
    if (
        role == SCREENSHOT_ROLE
        and doc_type.vehicle_role != SCREENSHOT_ROLE
        and _has_non_images(db, doc_type.id)
    ):
        # Its files would be read as phone screenshots (review N-5).
        raise BusinessRuleError(
            "This document type already holds files that are not PNG or JPEG "
            "images, so it cannot be the vehicle status screenshot type. "
            "Create a new document type for screenshots."
        )
    old_needs_verification = doc_type.needs_verification
    changed = _apply(doc_type, changes)
    if changed:
        # Turning the check off or on changes who must check what, so the
        # direction is recorded (review S-2).
        extra = (
            {
                "needs_verification": {
                    "from": old_needs_verification,
                    "to": doc_type.needs_verification,
                }
            }
            if "needs_verification" in changed
            else None
        )
        _audit(
            db,
            "document_type_updated",
            "document_type",
            doc_type.id,
            actor,
            changed,
            extra,
        )
    db.commit()
    return DocumentTypeRead.model_validate(doc_type)


# ---------- service document requirements ----------


def _requirement_read(
    req: ServiceDocumentRequirement, doc_type: DocumentType
) -> RequirementRead:
    return RequirementRead(
        id=req.id,
        document_type=DocumentTypeRef.model_validate(doc_type),
        is_required=req.is_required,
        allow_multiple=req.allow_multiple,
        is_active=req.is_active,
        description=req.description,
        sort_order=req.sort_order,
        created_at=req.created_at,
    )


def list_requirements(
    db: Session, service_id: int, active: bool | None
) -> list[RequirementRead]:
    if repo.get(db, Service, service_id) is None:
        raise NotFoundError("Service not found.")
    return [
        _requirement_read(r, t)
        for r, t in repo.list_requirements(db, service_id, active)
    ]


def add_requirement(
    db: Session, service_id: int, data: RequirementCreate, actor: User
) -> RequirementRead:
    if repo.get(db, Service, service_id) is None:
        raise NotFoundError("Service not found.")
    doc_type = repo.get(db, DocumentType, data.document_type_id)
    if doc_type is None:
        raise NotFoundError("Document type not found.")
    message = "This service already lists this document type."
    if repo.requirement_exists(db, service_id, doc_type.id):
        raise ConflictError(message)
    if not doc_type.is_active:
        raise BusinessRuleError("An inactive document type cannot be required.")
    req = _add_unique(
        db,
        ServiceDocumentRequirement(service_id=service_id, **data.model_dump()),
        message,
    )
    _audit(
        db,
        "service_requirement_added",
        "service",
        service_id,
        actor,
        extra={"requirement_id": req.id, "document_type": doc_type.code},
    )
    db.commit()
    return _requirement_read(req, doc_type)


def update_requirement(
    db: Session,
    service_id: int,
    requirement_id: int,
    data: RequirementUpdate,
    actor: User,
) -> RequirementRead:
    req = repo.get(db, ServiceDocumentRequirement, requirement_id)
    if req is None or req.service_id != service_id:
        raise NotFoundError("Requirement not found.")
    doc_type = repo.get(db, DocumentType, req.document_type_id)
    changes = data.model_dump(exclude_unset=True)
    if changes.get("is_active") and not doc_type.is_active:
        raise BusinessRuleError(
            "The document type is inactive. Reactivate it before this requirement."
        )
    changed = _apply(req, changes)
    if changed:
        _audit(
            db,
            "service_requirement_updated",
            "service",
            service_id,
            actor,
            changed,
            extra={"requirement_id": req.id, "document_type": doc_type.code},
        )
    db.commit()
    return _requirement_read(req, doc_type)


# ---------- logos ----------

# entity type (also the audit entity type) -> (model, image column, 404 text)
_LOGO_OWNERS = {
    "service_category": (ServiceCategory, "category_id", "Category not found."),
    "service": (Service, "service_id", "Service not found."),
}
_LOGO_RACE = "The logo was changed at the same time. Try again."


def _logo_column(db: Session, entity_type: str, owner_id: int) -> str:
    model, column, missing = _LOGO_OWNERS[entity_type]
    if repo.get(db, model, owner_id) is None:
        raise NotFoundError(missing)
    return column


def _set_logo(
    db: Session, entity_type: str, owner_id: int, logo: Logo, actor: User
) -> None:
    column = _logo_column(db, entity_type, owner_id)
    replaced = repo.delete_logo(db, column, owner_id)
    image = _add_unique(
        db,
        CatalogueImage(
            **{column: owner_id},
            content_type=logo.content_type,
            data=logo.data,
            sha256=logo.sha256,
            width=logo.width,
            height=logo.height,
            uploaded_by=actor.id,
        ),
        _LOGO_RACE,
    )
    _audit(
        db,
        f"{entity_type}_logo_set",
        entity_type,
        owner_id,
        actor,
        extra={
            "logo_version": image.id,
            "replaced_logo_version": replaced or None,
            "sha256": logo.sha256,
            "size_bytes": len(logo.data),
            "width": logo.width,
            "height": logo.height,
        },
    )
    _commit_unique(db, _LOGO_RACE)


def _remove_logo(db: Session, entity_type: str, owner_id: int, actor: User) -> None:
    column = _logo_column(db, entity_type, owner_id)
    removed = repo.delete_logo(db, column, owner_id)
    if removed:
        _audit(
            db,
            f"{entity_type}_logo_removed",
            entity_type,
            owner_id,
            actor,
            extra={"logo_version": removed},
        )
    db.commit()


def get_logo(db: Session, entity_type: str, owner_id: int) -> CatalogueImage:
    """The stored logo; 404 if the owner does not exist or has none."""
    column = _logo_column(db, entity_type, owner_id)
    image = repo.get_logo(db, column, owner_id)
    if image is None:
        raise NotFoundError("No logo.")
    return image


def set_category_logo(
    db: Session, category_id: int, logo: Logo, actor: User
) -> CategoryRead:
    _set_logo(db, "service_category", category_id, logo, actor)
    return get_category(db, category_id)


def remove_category_logo(db: Session, category_id: int, actor: User) -> None:
    _remove_logo(db, "service_category", category_id, actor)


def set_service_logo(
    db: Session, service_id: int, logo: Logo, actor: User
) -> ServiceRead:
    _set_logo(db, "service", service_id, logo, actor)
    return get_service(db, service_id)


def remove_service_logo(db: Session, service_id: int, actor: User) -> None:
    _remove_logo(db, "service", service_id, actor)
