from typing import Annotated

from fastapi import APIRouter, Query

from app.core.dependencies import AUTH_RESPONSES, CurrentUser, DbSession
from app.schemas.dues import DuesListResponse
from app.schemas.job import MAX_DB_INT
from app.services import dues_service

# Admins see all dues; employees those on jobs they are assigned to.
router = APIRouter(prefix="/dues", tags=["dues"], responses=AUTH_RESPONSES)


@router.get("", response_model=DuesListResponse)
def list_dues(
    user: CurrentUser,
    db: DbSession,
    page: Annotated[int, Query(ge=1, le=1_000_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
    search: Annotated[
        str | None,
        Query(
            max_length=200,
            description="Name, 4+ digits of the phone number, or a vehicle "
            "registration number (as for GET /customers)",
        ),
    ] = None,
    customer_id: Annotated[int | None, Query(gt=0, le=MAX_DB_INT)] = None,
) -> DuesListResponse:
    """Customers who still owe money on jobs that are not cancelled, most
    owed first, with each job's fees, payments and balance."""
    return dues_service.list_dues(
        db,
        user,
        page=page,
        page_size=page_size,
        search=search,
        customer_id=customer_id,
    )
