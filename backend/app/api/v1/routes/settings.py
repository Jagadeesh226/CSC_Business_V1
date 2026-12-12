from fastapi import APIRouter

from app.core.dependencies import AUTH_RESPONSES, AdminUser, CurrentUser, DbSession
from app.schemas.birthday import BirthdayGreetingRead, BirthdayGreetingUpdate
from app.services import birthday_service

# Any signed-in user reads settings; only admins change them (audited).
router = APIRouter(prefix="/settings", tags=["settings"], responses=AUTH_RESPONSES)


@router.get("/birthday-greeting", response_model=BirthdayGreetingRead)
def get_birthday_greeting(user: CurrentUser, db: DbSession) -> BirthdayGreetingRead:
    return birthday_service.get_greeting(db)


@router.put("/birthday-greeting", response_model=BirthdayGreetingRead)
def set_birthday_greeting(
    payload: BirthdayGreetingUpdate, user: AdminUser, db: DbSession
) -> BirthdayGreetingRead:
    """Admins only. At most 500 characters, and must contain {name}."""
    return birthday_service.set_greeting(db, payload, user)
