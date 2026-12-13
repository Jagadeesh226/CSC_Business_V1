from typing import Annotated

from fastapi import (
    APIRouter,
    File,
    Header,
    Path,
    Query,
    Response,
    UploadFile,
    status,
)
from fastapi.concurrency import run_in_threadpool

from app.api.v1.routes.jobs import RULE_422
from app.core.dependencies import AUTH_RESPONSES, AdminUser, CurrentUser, DbSession
from app.schemas.catalogue import (
    CatalogueSort,
    CategoryCreate,
    CategoryRead,
    CategoryTab,
    CategoryUpdate,
    DocumentTypeCreate,
    DocumentTypeRead,
    DocumentTypeUpdate,
    RequirementCreate,
    RequirementRead,
    RequirementUpdate,
    ServiceCreate,
    ServiceRead,
    ServiceUpdate,
)
from app.schemas.error import ErrorResponse
from app.schemas.job import MAX_DB_INT
from app.services import catalogue_service as svc
from app.services.file_validation import FileTooLargeError
from app.services.logo_image import MAX_LOGO_BYTES, TOO_LARGE, normalise_logo

# Everyone signed in reads the catalogue; only admins change it.
router = APIRouter(tags=["catalogue"], responses=AUTH_RESPONSES)

Id = Annotated[int, Path(gt=0, le=MAX_DB_INT)]
Active = Annotated[
    bool | None, Query(description="true: only active; false: only inactive")
]
NOT_FOUND = {404: {"model": ErrorResponse, "description": "Not found"}}
CONFLICT = {409: {"model": ErrorResponse, "description": "Code or name already used"}}
WRITE = {**NOT_FOUND, **CONFLICT, 422: RULE_422}
Tab = Annotated[
    CategoryTab | None,
    Query(description="Only categories (or services of categories) on this tab"),
]
Sort = Annotated[
    CatalogueSort,
    Query(
        description="default: the admin's order. popular: most jobs in the "
        "last 90 days first (cancelled jobs not counted), then sort_order, "
        "name, id."
    ),
]


@router.get("/service-categories", response_model=list[CategoryRead])
def list_categories(
    user: CurrentUser,
    db: DbSession,
    active: Active = None,
    tab: Tab = None,
    sort: Sort = CatalogueSort.DEFAULT,
):
    return svc.list_categories(db, active, tab, sort)


@router.post(
    "/service-categories",
    response_model=CategoryRead,
    status_code=status.HTTP_201_CREATED,
    responses=CONFLICT,
)
def create_category(payload: CategoryCreate, admin: AdminUser, db: DbSession):
    return svc.create_category(db, payload, admin)


@router.patch(
    "/service-categories/{category_id}", response_model=CategoryRead, responses=WRITE
)
def update_category(
    category_id: Id, payload: CategoryUpdate, admin: AdminUser, db: DbSession
):
    return svc.update_category(db, category_id, payload, admin)


@router.get("/services", response_model=list[ServiceRead])
def list_services(
    user: CurrentUser,
    db: DbSession,
    active: Active = None,
    category_id: Annotated[int | None, Query(gt=0, le=MAX_DB_INT)] = None,
    tab: Tab = None,
    sort: Sort = CatalogueSort.DEFAULT,
):
    return svc.list_services(db, active, category_id, tab, sort)


@router.post(
    "/services",
    response_model=ServiceRead,
    status_code=status.HTTP_201_CREATED,
    responses=WRITE,
)
def create_service(payload: ServiceCreate, admin: AdminUser, db: DbSession):
    return svc.create_service(db, payload, admin)


@router.get("/services/{service_id}", response_model=ServiceRead, responses=NOT_FOUND)
def get_service(service_id: Id, user: CurrentUser, db: DbSession):
    return svc.get_service(db, service_id)


@router.patch("/services/{service_id}", response_model=ServiceRead, responses=WRITE)
def update_service(
    service_id: Id, payload: ServiceUpdate, admin: AdminUser, db: DbSession
):
    return svc.update_service(db, service_id, payload, admin)


@router.get(
    "/services/{service_id}/document-requirements",
    response_model=list[RequirementRead],
    responses=NOT_FOUND,
)
def list_requirements(
    service_id: Id, user: CurrentUser, db: DbSession, active: Active = None
):
    return svc.list_requirements(db, service_id, active)


@router.post(
    "/services/{service_id}/document-requirements",
    response_model=RequirementRead,
    status_code=status.HTTP_201_CREATED,
    responses=WRITE,
)
def add_requirement(
    service_id: Id, payload: RequirementCreate, admin: AdminUser, db: DbSession
):
    return svc.add_requirement(db, service_id, payload, admin)


@router.patch(
    "/services/{service_id}/document-requirements/{requirement_id}",
    response_model=RequirementRead,
    responses=NOT_FOUND,
)
def update_requirement(
    service_id: Id,
    requirement_id: Id,
    payload: RequirementUpdate,
    admin: AdminUser,
    db: DbSession,
):
    return svc.update_requirement(db, service_id, requirement_id, payload, admin)


@router.get("/document-types", response_model=list[DocumentTypeRead])
def list_document_types(user: CurrentUser, db: DbSession, active: Active = None):
    return svc.list_document_types(db, active)


@router.post(
    "/document-types",
    response_model=DocumentTypeRead,
    status_code=status.HTTP_201_CREATED,
    responses=CONFLICT,
)
def create_document_type(payload: DocumentTypeCreate, admin: AdminUser, db: DbSession):
    return svc.create_document_type(db, payload, admin)


@router.patch(
    "/document-types/{type_id}", response_model=DocumentTypeRead, responses=NOT_FOUND
)
def update_document_type(
    type_id: Id, payload: DocumentTypeUpdate, admin: AdminUser, db: DbSession
):
    return svc.update_document_type(db, type_id, payload, admin)


# ---------- logos ----------
# Admins upload a PNG, JPEG or WebP (up to 2 MB); it is checked from its
# bytes and stored as a clean PNG thumbnail (at most 256 px). Everyone
# signed in can load it. Reads carry logo_version: load .../logo?v=N, which
# the browser may cache privately for a day.

LOGO_UPLOAD = {
    **NOT_FOUND,
    409: {"model": ErrorResponse, "description": "Changed at the same time"},
    413: {"model": ErrorResponse, "description": "File too large"},
    422: RULE_422,
}
LOGO_FILE = {
    **NOT_FOUND,
    200: {"content": {"image/png": {}}, "description": "The logo (PNG)"},
    304: {"description": "Not modified (If-None-Match matched the ETag)"},
}
LogoFile = Annotated[
    UploadFile, File(description="PNG, JPEG or WebP image, up to 2 MB")
]
IfNoneMatch = Annotated[str | None, Header()]
# Only makes the URL change with each upload (so a cached copy of an older
# logo is never used); the server ignores its value.
CacheKey = Annotated[
    int | None, Query(alias="v", description="logo_version; ignored by the server")
]


async def _read_logo(upload: UploadFile):
    """Read at most 2 MB (+1 to detect larger files), then check and shrink
    the picture off the event loop."""
    chunks, total = [], 0
    while chunk := await upload.read(256 * 1024):
        total += len(chunk)
        if total > MAX_LOGO_BYTES:
            raise FileTooLargeError(TOO_LARGE)
        chunks.append(chunk)
    return await run_in_threadpool(normalise_logo, b"".join(chunks))


def _etag_matches(if_none_match: str | None, etag: str) -> bool:
    if not if_none_match:
        return False
    tags = {t.strip().removeprefix("W/") for t in if_none_match.split(",")}
    return "*" in tags or etag in tags


def _logo_response(db, entity_type: str, owner_id: int, if_none_match) -> Response:
    image = svc.get_logo(db, entity_type, owner_id)
    etag = f'"{image.sha256}"'
    headers = {
        "ETag": etag,
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
    }
    if _etag_matches(if_none_match, etag):
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    return Response(content=image.data, media_type=image.content_type, headers=headers)


@router.put(
    "/service-categories/{category_id}/logo",
    response_model=CategoryRead,
    responses=LOGO_UPLOAD,
)
async def set_category_logo(
    category_id: Id, admin: AdminUser, db: DbSession, file: LogoFile
):
    logo = await _read_logo(file)
    return await run_in_threadpool(svc.set_category_logo, db, category_id, logo, admin)


@router.get(
    "/service-categories/{category_id}/logo",
    response_class=Response,
    responses=LOGO_FILE,
)
def get_category_logo(
    category_id: Id,
    user: CurrentUser,
    db: DbSession,
    if_none_match: IfNoneMatch = None,
    v: CacheKey = None,
):
    return _logo_response(db, "service_category", category_id, if_none_match)


@router.delete(
    "/service-categories/{category_id}/logo",
    status_code=status.HTTP_204_NO_CONTENT,
    responses=NOT_FOUND,
)
def remove_category_logo(category_id: Id, admin: AdminUser, db: DbSession):
    svc.remove_category_logo(db, category_id, admin)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put(
    "/services/{service_id}/logo", response_model=ServiceRead, responses=LOGO_UPLOAD
)
async def set_service_logo(
    service_id: Id, admin: AdminUser, db: DbSession, file: LogoFile
):
    logo = await _read_logo(file)
    return await run_in_threadpool(svc.set_service_logo, db, service_id, logo, admin)


@router.get("/services/{service_id}/logo", response_class=Response, responses=LOGO_FILE)
def get_service_logo(
    service_id: Id,
    user: CurrentUser,
    db: DbSession,
    if_none_match: IfNoneMatch = None,
    v: CacheKey = None,
):
    return _logo_response(db, "service", service_id, if_none_match)


@router.delete(
    "/services/{service_id}/logo",
    status_code=status.HTTP_204_NO_CONTENT,
    responses=NOT_FOUND,
)
def remove_service_logo(service_id: Id, admin: AdminUser, db: DbSession):
    svc.remove_service_logo(db, service_id, admin)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
