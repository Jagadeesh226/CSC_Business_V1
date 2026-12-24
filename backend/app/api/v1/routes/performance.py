from datetime import date
from typing import Annotated

from fastapi import APIRouter, Path, Query, status

from app.api.v1.routes.jobs import MAX_PAGE, RULE_422
from app.core.dependencies import AUTH_RESPONSES, AdminUser, CurrentUser, DbSession
from app.schemas.error import ErrorResponse
from app.schemas.job import MAX_DB_INT
from app.schemas.performance import (
    MONTH_PATTERN,
    BonusCancel,
    BonusCreate,
    BonusRead,
    CountedJobPage,
    EmployeePerformance,
    EmployeesOverview,
    JobCheck,
    Leaderboard,
    LeaderboardPeriod,
    MyPerformance,
    TargetsRead,
    TargetsUpdate,
)
from app.services import performance_service, target_service

# The leaderboard and the targets are for all staff; an employee's own page
# is for them and for admins; the rest is for admins only.
router = APIRouter(
    prefix="/performance", tags=["performance"], responses=AUTH_RESPONSES
)

Id = Annotated[int, Path(gt=0, le=MAX_DB_INT)]
MonthQuery = Annotated[
    str | None,
    Query(pattern=MONTH_PATTERN, description='A month as "2026-12" (default: this)'),
]
EMPLOYEE_404 = {404: {"model": ErrorResponse, "description": "Employee not found"}}


@router.get("/me", response_model=MyPerformance)
def my_performance(user: CurrentUser, db: DbSession) -> MyPerformance:
    """My completed jobs today and this month against the targets."""
    return performance_service.my_performance(db, user)


@router.get("/leaderboard", response_model=Leaderboard)
def leaderboard(
    user: CurrentUser,
    db: DbSession,
    period: LeaderboardPeriod = LeaderboardPeriod.TODAY,
) -> Leaderboard:
    """Employees by completed jobs. Pending and cancelled jobs never count."""
    return performance_service.leaderboard(db, period)


@router.get("/employees", response_model=EmployeesOverview, responses={422: RULE_422})
def employees(
    user: AdminUser, db: DbSession, month: MonthQuery = None
) -> EmployeesOverview:
    """Admins: every employee's status in a month, and bonuses to give."""
    return performance_service.employees(db, month)


@router.get(
    "/employees/{user_id}",
    response_model=EmployeePerformance,
    responses={**EMPLOYEE_404, 422: RULE_422},
)
def employee(
    user_id: Id, user: CurrentUser, db: DbSession, month: MonthQuery = None
) -> EmployeePerformance:
    """One employee's month, day by day (admins, or the employee)."""
    return performance_service.employee(db, user, user_id, month)


@router.get(
    "/employees/{user_id}/jobs",
    response_model=CountedJobPage,
    responses={**EMPLOYEE_404, 422: RULE_422},
)
def employee_jobs(
    user_id: Id,
    user: CurrentUser,
    db: DbSession,
    month: MonthQuery = None,
    day: Annotated[date | None, Query(description="One day of that month")] = None,
    check: Annotated[
        JobCheck | None, Query(description="Admins: jobs worth a second look")
    ] = None,
    page: Annotated[int, Query(ge=1, le=MAX_PAGE)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> CountedJobPage:
    """The jobs behind the number: the ones that count for the employee."""
    return performance_service.employee_jobs(
        db,
        user,
        user_id,
        month=month,
        day=day,
        check=check,
        page=page,
        page_size=page_size,
    )


@router.post(
    "/employees/{user_id}/bonus",
    response_model=BonusRead,
    status_code=status.HTTP_201_CREATED,
    responses={
        **EMPLOYEE_404,
        409: {"model": ErrorResponse, "description": "Already given for that month"},
        422: RULE_422,
    },
)
def give_bonus(
    user_id: Id, payload: BonusCreate, user: AdminUser, db: DbSession
) -> BonusRead:
    """Admins: record the bonus for a month whose target was reached. It is
    a record only; no money is moved."""
    return performance_service.give_bonus(db, user_id, payload, user)


@router.post(
    "/bonuses/{bonus_id}/cancel",
    response_model=BonusRead,
    responses={
        404: {"model": ErrorResponse, "description": "Bonus not found"},
        409: {"model": ErrorResponse, "description": "Already undone"},
    },
)
def cancel_bonus(
    bonus_id: Id, payload: BonusCancel, user: AdminUser, db: DbSession
) -> BonusRead:
    """Admins: undo a bonus given by mistake. The record is kept."""
    return performance_service.cancel_bonus(db, bonus_id, payload.reason, user)


@router.get("/targets", response_model=TargetsRead)
def get_targets(user: CurrentUser, db: DbSession) -> TargetsRead:
    """The daily and monthly targets and the bonus, for all staff to see."""
    return target_service.get_targets(db)


@router.put("/targets", response_model=TargetsRead)
def set_targets(payload: TargetsUpdate, user: AdminUser, db: DbSession) -> TargetsRead:
    """Admins: change them from this month or from next month on."""
    return target_service.set_targets(db, payload, user)
