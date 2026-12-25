from datetime import date
from typing import Annotated

from fastapi import APIRouter, File, Header, Path, Query, Response, UploadFile, status
from fastapi.concurrency import run_in_threadpool

from app.core.dependencies import AUTH_RESPONSES, CurrentUser, DbSession
from app.schemas.birthday import BirthdayListResponse
from app.schemas.customer import (
    CustomerCreate,
    CustomerCreated,
    CustomerDuplicateConflict,
    CustomerListResponse,
    CustomerRead,
    CustomerSort,
    CustomerUpdate,
)
from app.schemas.error import ErrorResponse
from app.schemas.job import MAX_DB_INT
from app.services import birthday_service, customer_photo_service, customer_service
from app.services.file_validation import FileTooLargeError

# permissions.md: admins and employees view, create and update customers.
router = APIRouter(prefix="/customers", tags=["customers"], responses=AUTH_RESPONSES)

CustomerId = Annotated[int, Path(gt=0, le=MAX_DB_INT)]
NOT_FOUND = {404: {"model": ErrorResponse, "description": "Customer not found"}}


@router.get("", response_model=CustomerListResponse)
def list_customers(
    user: CurrentUser,
    db: DbSession,
    page: Annotated[int, Query(ge=1, le=1_000_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
    search: Annotated[
        str | None,
        Query(
            max_length=200,
            description="Name, 4+ digits of the phone number, or a vehicle registration number",
        ),
    ] = None,
    sort: Annotated[
        CustomerSort,
        Query(
            description="regular (default): most visits in the last year "
            "first, then latest visit, name; name: by name; recent: newest "
            "customer first",
        ),
    ] = "regular",
) -> CustomerListResponse:
    return customer_service.list_customers(
        db, page=page, page_size=page_size, search=search, sort=sort, viewer=user
    )


@router.get("/birthdays", response_model=BirthdayListResponse)
def list_birthdays(
    user: CurrentUser,
    db: DbSession,
    on: Annotated[
        date | None,
        Query(
            description="YYYY-MM-DD; default today (Asia/Kolkata). 29 February "
            "birthdays are listed on 28 February in other years."
        ),
    ] = None,
) -> BirthdayListResponse:
    """Customers whose birthday is on that date, with a WhatsApp greeting
    link for each valid Indian mobile number."""
    return birthday_service.list_birthdays(db, on)


@router.post(
    "",
    response_model=CustomerCreated,
    status_code=status.HTTP_201_CREATED,
    responses={
        404: {
            "model": ErrorResponse,
            "description": "document_read_id not found (or not yours)",
        },
        409: {
            "model": CustomerDuplicateConflict,
            "description": "May already exist; nothing was created. Use the "
            "existing customer, or send allow_duplicate=true to create anyway.",
        },
    },
)
def create_customer(
    payload: CustomerCreate, user: CurrentUser, db: DbSession
) -> CustomerCreated:
    """Create a customer, checking first for one with the same name or
    phone number. 409 is also returned (plain ``detail``) when
    ``document_read_id`` was already used."""
    return customer_service.create_customer(db, payload, actor=user)


@router.get("/{customer_id}", response_model=CustomerRead, responses=NOT_FOUND)
def get_customer(
    customer_id: CustomerId, user: CurrentUser, db: DbSession
) -> CustomerRead:
    return customer_service.get_customer(db, customer_id, viewer=user)


@router.patch("/{customer_id}", response_model=CustomerRead, responses=NOT_FOUND)
def update_customer(
    customer_id: CustomerId, payload: CustomerUpdate, user: CurrentUser, db: DbSession
) -> CustomerRead:
    return customer_service.update_customer(db, customer_id, payload, actor=user)


# ---------- profile picture ----------
# Found on the customer's documents, or chosen by staff. Whoever may see and
# change the customer may see and change it. The browser keeps a copy but
# asks every time (ETag), so it is never shown without being signed in.

PHOTO_FILE = {
    404: {"model": ErrorResponse, "description": "No such customer, or no picture"},
    200: {"content": {"image/jpeg": {}}, "description": "The picture (JPEG)"},
    304: {"description": "Not modified (If-None-Match matched the ETag)"},
}


@router.get("/{customer_id}/photo", response_class=Response, responses=PHOTO_FILE)
def get_customer_photo(
    customer_id: CustomerId,
    user: CurrentUser,
    db: DbSession,
    if_none_match: Annotated[str | None, Header()] = None,
    v: Annotated[
        int | None, Query(description="photo_version; ignored by the server")
    ] = None,
):
    version, data = customer_photo_service.get_photo(db, customer_id)
    etag = f'"photo-{version}"'
    headers = {
        "ETag": etag,
        "Cache-Control": "private, no-cache",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
    }
    sent = [t.strip().removeprefix("W/") for t in (if_none_match or "").split(",")]
    if etag in sent:
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    return Response(
        content=data, media_type=customer_photo_service.CONTENT_TYPE, headers=headers
    )


@router.put(
    "/{customer_id}/photo",
    response_model=CustomerRead,
    responses={
        **NOT_FOUND,
        413: {"model": ErrorResponse, "description": "File too large"},
    },
)
async def set_customer_photo(
    customer_id: CustomerId,
    user: CurrentUser,
    db: DbSession,
    file: Annotated[
        UploadFile, File(description="PNG, JPEG or WebP image, up to 10 MB")
    ],
) -> CustomerRead:
    """Put a picture in place of the one there is. It is cut to a square
    around the face and stored small, without the photo's own data."""
    data = await file.read(customer_photo_service.MAX_BYTES + 1)
    if len(data) > customer_photo_service.MAX_BYTES:
        raise FileTooLargeError(customer_photo_service.TOO_LARGE)

    def save() -> CustomerRead:
        image = customer_photo_service.prepare_upload(data)
        customer_photo_service.set_photo(db, customer_id, image, user)
        return customer_service.get_customer(db, customer_id, viewer=user)

    return await run_in_threadpool(save)


@router.delete("/{customer_id}/photo", response_model=CustomerRead, responses=NOT_FOUND)
def remove_customer_photo(
    customer_id: CustomerId, user: CurrentUser, db: DbSession
) -> CustomerRead:
    """Back to no picture. None is taken from a document again; staff can
    still add one."""
    customer_photo_service.remove_photo(db, customer_id, user)
    return customer_service.get_customer(db, customer_id, viewer=user)
