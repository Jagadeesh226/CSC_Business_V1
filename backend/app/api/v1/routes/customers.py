from datetime import date
from typing import Annotated

from fastapi import APIRouter, Path, Query, status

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
from app.services import birthday_service, customer_service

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
