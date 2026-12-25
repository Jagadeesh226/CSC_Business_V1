from typing import Annotated

from fastapi import APIRouter, Path, Query, Response, status

from app.core.dependencies import AUTH_RESPONSES, CurrentUser, DbSession
from app.schemas.challan import (
    ChallanAnswer,
    ChallanCheckRead,
    ChallanCheckSummary,
    ChallanPaymentRead,
)
from app.schemas.error import ErrorResponse
from app.schemas.job import MAX_DB_INT
from app.services import challan_service as svc

# e-Challan checks ("View challan" on a vehicle). Who may: anyone who may
# view the vehicle (others get 404). The CAPTCHA is always typed by a
# person. Nothing is ever paid here: a person pays on the payment page.
router = APIRouter(tags=["challans"], responses=AUTH_RESPONSES)

Id = Annotated[int, Path(gt=0, le=MAX_DB_INT)]
NOT_FOUND = {404: {"model": ErrorResponse, "description": "Not found"}}
NO_CAPTCHA = {
    **NOT_FOUND,
    409: {"model": ErrorResponse, "description": "No CAPTCHA is waiting"},
}
PRIVATE_IMAGE = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
}


@router.post(
    "/vehicles/{vehicle_id}/challan-checks",
    response_model=ChallanCheckRead,
    status_code=status.HTTP_202_ACCEPTED,
    responses={
        **NOT_FOUND,
        422: {
            "model": ErrorResponse,
            "description": "The vehicle has no registration number",
        },
        429: {
            "model": ErrorResponse,
            "description": "Too many checks open at once; see Retry-After",
        },
    },
)
def start_check(vehicle_id: Id, user: CurrentUser, db: DbSession) -> ChallanCheckRead:
    """Start looking up the vehicle's pending e-Challans. When the vehicle
    already has a check in progress (started by anyone), that check is
    returned instead. Poll GET /challan-checks/{id}: when
    ``captcha_waiting`` is true, show GET .../captcha to the person and send
    what they read to POST .../answer."""
    check, _ = svc.start_check(db, vehicle_id, user)
    return check


@router.get(
    "/vehicles/{vehicle_id}/challan-checks",
    response_model=list[ChallanCheckSummary],
    responses=NOT_FOUND,
)
def list_checks(
    vehicle_id: Id,
    user: CurrentUser,
    db: DbSession,
    limit: Annotated[int, Query(ge=1, le=50)] = 5,
) -> list[ChallanCheckSummary]:
    """The vehicle's latest checks, newest first."""
    return svc.list_for_vehicle(db, vehicle_id, user, limit)


@router.get(
    "/challan-checks/{check_id}",
    response_model=ChallanCheckRead,
    responses=NOT_FOUND,
)
def get_check(check_id: Id, user: CurrentUser, db: DbSession) -> ChallanCheckRead:
    return svc.get_check(db, check_id, user)


@router.get(
    "/challan-checks/{check_id}/captcha",
    responses={
        **NOT_FOUND,
        200: {"content": {"image/png": {}}, "description": "The CAPTCHA picture"},
    },
)
def captcha(check_id: Id, user: CurrentUser, db: DbSession) -> Response:
    """Only while the check waits for a CAPTCHA (404 otherwise)."""
    data = svc.captcha_image(db, check_id, user)
    return Response(content=data, media_type="image/png", headers=PRIVATE_IMAGE)


@router.post(
    "/challan-checks/{check_id}/answer",
    response_model=ChallanCheckRead,
    status_code=status.HTTP_202_ACCEPTED,
    responses=NO_CAPTCHA,
)
def answer(
    check_id: Id, payload: ChallanAnswer, user: CurrentUser, db: DbSession
) -> ChallanCheckRead:
    """Send what the person read (case-sensitive). The check moves to
    ``checking``; poll it for the result, or a new CAPTCHA after a wrong
    answer (3 tries)."""
    return svc.answer(db, check_id, payload.captcha, user)


@router.post(
    "/challan-checks/{check_id}/new-captcha",
    response_model=ChallanCheckRead,
    status_code=status.HTTP_202_ACCEPTED,
    responses=NO_CAPTCHA,
)
def new_captcha(check_id: Id, user: CurrentUser, db: DbSession) -> ChallanCheckRead:
    """Ask for another CAPTCHA picture (hard to read). ``captcha_version``
    changes when it is ready."""
    return svc.request_new_captcha(db, check_id, user)


@router.get(
    "/challan-checks/{check_id}/items/{item_id}/pictures/{n}",
    responses={
        **NOT_FOUND,
        200: {
            "content": {"image/jpeg": {}, "image/png": {}},
            "description": "The picture behind the challan's eye button",
        },
    },
)
def picture(
    check_id: Id,
    item_id: Id,
    n: Annotated[int, Path(ge=1, le=10)],
    user: CurrentUser,
    db: DbSession,
) -> Response:
    """Picture ``n`` (from 1) of a challan; audited. Kept for 7 days."""
    data, content_type = svc.picture(db, check_id, item_id, n, user)
    return Response(content=data, media_type=content_type, headers=PRIVATE_IMAGE)


@router.post(
    "/challan-checks/{check_id}/items/{item_id}/payment",
    response_model=ChallanPaymentRead,
    status_code=status.HTTP_202_ACCEPTED,
    responses={
        **NOT_FOUND,
        409: {
            "model": ErrorResponse,
            "description": "Not offered for this challan, or the list is too old",
        },
    },
)
def start_payment(
    check_id: Id, item_id: Id, user: CurrentUser, db: DbSession
) -> ChallanPaymentRead:
    """Go on to the page where the person pays this challan (only items with
    ``can_prepare_payment``, within 5 minutes of the check). Call it only
    after the person accepted the payment site's terms. Nothing is paid.
    Asking again returns the same payment. Poll the GET until ``ready``."""
    return svc.start_payment(db, check_id, item_id, user)


@router.get(
    "/challan-checks/{check_id}/items/{item_id}/payment",
    response_model=ChallanPaymentRead,
    responses=NOT_FOUND,
)
def get_payment(
    check_id: Id, item_id: Id, user: CurrentUser, db: DbSession
) -> ChallanPaymentRead:
    return svc.get_payment(db, check_id, item_id, user)
