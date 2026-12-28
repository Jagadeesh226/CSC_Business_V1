from typing import Annotated

from fastapi import APIRouter, Path, status

from app.api.v1.routes.jobs import RULE_422
from app.core.dependencies import AUTH_RESPONSES, AdminUser, DbSession
from app.schemas.cost import CostRead, CostWrite
from app.schemas.error import ErrorResponse
from app.schemas.job import MAX_DB_INT
from app.services import cost_service

# Other costs of the centre (electricity, internet, rent), admins only. The
# ones that count in a period are listed by GET /reports/profit.
router = APIRouter(prefix="/costs", tags=["reports"], responses=AUTH_RESPONSES)

Id = Annotated[int, Path(gt=0, le=MAX_DB_INT)]
COST_404 = {404: {"model": ErrorResponse, "description": "Cost not found"}}


@router.post(
    "",
    response_model=CostRead,
    status_code=status.HTTP_201_CREATED,
    responses={422: RULE_422},
)
def add_cost(data: CostWrite, user: AdminUser, db: DbSession) -> CostRead:
    """Add what the centre paid, once or for every month. Audited."""
    return cost_service.add(db, data, user)


@router.put(
    "/{cost_id}", response_model=CostRead, responses={**COST_404, 422: RULE_422}
)
def change_cost(
    cost_id: Id, data: CostWrite, user: AdminUser, db: DbSession
) -> CostRead:
    """Correct a cost, in every month it counts. Audited."""
    return cost_service.change(db, cost_id, data, user)


@router.delete("/{cost_id}", status_code=status.HTTP_204_NO_CONTENT, responses=COST_404)
def remove_cost(cost_id: Id, user: AdminUser, db: DbSession) -> None:
    """Take a cost out of the profit, also of past days. Audited."""
    cost_service.remove(db, cost_id, user)
