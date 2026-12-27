from typing import Annotated

from fastapi import APIRouter, Path, Query, Response, status

from app.core.dependencies import AUTH_RESPONSES, CurrentUser, DbSession
from app.schemas.electricity import (
    BillState,
    ElectricityBillList,
    ElectricityBillRead,
    ElectricityBillUpdate,
    ElectricityLookupCreate,
    ElectricityLookupRead,
)
from app.schemas.error import ErrorResponse
from app.schemas.job import MAX_DB_INT
from app.services import electricity_service as svc

# Admins see every bill; employees those they looked up themselves.
router = APIRouter(
    prefix="/electricity-bills", tags=["electricity bills"], responses=AUTH_RESPONSES
)

Id = Annotated[int, Path(gt=0, le=MAX_DB_INT)]
NOT_FOUND = {404: {"model": ErrorResponse, "description": "Not found"}}


@router.post(
    "/lookups",
    response_model=ElectricityLookupRead,
    status_code=status.HTTP_202_ACCEPTED,
    responses={409: {"model": ErrorResponse, "description": "Too many searches"}},
)
def search_bill(
    body: ElectricityLookupCreate, user: CurrentUser, db: DbSession
) -> ElectricityLookupRead:
    """Search the Goa electricity payment site for a contract account number.
    Done in the background: poll GET /electricity-bills/lookups/{id}. The bill
    found is saved. Nothing is paid."""
    return svc.request_lookup(db, body.contract_account, user)


@router.get(
    "/lookups/{lookup_id}", response_model=ElectricityLookupRead, responses=NOT_FOUND
)
def get_search(
    lookup_id: Id, user: CurrentUser, db: DbSession
) -> ElectricityLookupRead:
    return svc.get_lookup(db, lookup_id, user)


@router.get("", response_model=ElectricityBillList)
def list_bills(
    user: CurrentUser,
    db: DbSession,
    state: BillState = BillState.ALL,
    search: Annotated[
        str | None,
        Query(max_length=100, description="Name, contract account or bill number"),
    ] = None,
    page: Annotated[int, Query(ge=1, le=1_000_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> ElectricityBillList:
    return svc.list_bills(
        db, user, state=state, search=search, page=page, page_size=page_size
    )


@router.get("/{bill_id}", response_model=ElectricityBillRead, responses=NOT_FOUND)
def get_bill(bill_id: Id, user: CurrentUser, db: DbSession) -> ElectricityBillRead:
    return svc.get_bill(db, bill_id, user)


@router.patch("/{bill_id}", response_model=ElectricityBillRead, responses=NOT_FOUND)
def update_bill(
    bill_id: Id, body: ElectricityBillUpdate, user: CurrentUser, db: DbSession
) -> ElectricityBillRead:
    """Mark the bill as paid, or not paid. Its reminders stop, or start again."""
    return svc.set_paid(db, bill_id, body.paid, user)


@router.delete(
    "/{bill_id}", status_code=status.HTTP_204_NO_CONTENT, responses=NOT_FOUND
)
def remove_bill(bill_id: Id, user: CurrentUser, db: DbSession) -> Response:
    """Take a bill off the list (a wrong number was searched): the person who
    added it, or an admin."""
    svc.remove(db, bill_id, user)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
