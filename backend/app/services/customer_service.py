import math
import re
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.masking import digits, mask_phone
from app.core.vehicle_numbers import looks_like_registration, normalize
from app.models import Customer, User
from app.repositories import customer_repository as repo
from app.repositories import dues_repository
from app.schemas.customer import (
    CustomerCreate,
    CustomerCreated,
    CustomerListResponse,
    CustomerRead,
    CustomerSummary,
    CustomerUpdate,
)
from app.services import audit_service
from app.services.errors import ConflictError, NotFoundError

# At most this many possible duplicates are listed (and audited).
MAX_DUPLICATES_SHOWN = 10


class PossibleDuplicateCustomer(ConflictError):
    def __init__(self, duplicates: list[CustomerSummary]) -> None:
        super().__init__(
            "This customer may already exist. Use the existing customer, or "
            "create a new one only if it is a different person."
        )
        self.duplicates = duplicates

    def body(self) -> dict:
        return {
            "detail": self.detail,
            "possible_duplicates": [d.model_dump(mode="json") for d in self.duplicates],
        }


# permissions.md: admins and employees view, create and update customers.
# Phone numbers are sensitive: masked in lists, shown in full on a customer's
# own record. Audit entries record which fields changed, never the values.


ZERO = Decimal("0.00")


def dues_visible_to(viewer: User | None) -> int | None:
    """Whose dues a viewer sees: everyone's for admins (None), otherwise only
    those on jobs the viewer is actively assigned to."""
    return viewer.id if viewer is not None and viewer.role != "admin" else None


def _balances(
    db: Session, customers: list[Customer], viewer: User | None
) -> dict[int, Decimal]:
    return dues_repository.balances_for_customers(
        db, [c.id for c in customers], dues_visible_to(viewer)
    )


def _summary(customer: Customer, balances: dict[int, Decimal]) -> CustomerSummary:
    return CustomerSummary(
        id=customer.id,
        name=customer.name,
        phone_masked=mask_phone(customer.phone),
        created_at=customer.created_at,
        balance_due=balances.get(customer.id, ZERO),
    )


def _read(db: Session, customer: Customer, viewer: User | None) -> CustomerRead:
    return CustomerRead.model_validate(customer).model_copy(
        update={"balance_due": _balances(db, [customer], viewer).get(customer.id, ZERO)}
    )


_PHONE_QUERY = re.compile(r"^\+?[0-9 ()-]+$")


def _parse_search(search: str | None) -> tuple[str | None, str | None]:
    """A query made only of phone characters searches phone numbers; anything
    else searches names. "+91 98765 43210" and "098765 43210" both look for
    9876543210. A phone search needs at least 4 digits."""
    search = (search or "").strip()
    if not search:
        return None, None
    if not _PHONE_QUERY.match(search):
        return search, None
    d = digits(search)
    if search.startswith("+") and d.startswith("91"):
        d = d[2:]
    elif len(d) == 11 and d.startswith("0"):
        d = d[1:]
    return None, d if len(d) >= 4 else None


def search_filters(search: str | None, viewer: User | None) -> dict | None:
    """Keyword arguments for ``customer_repository.search_conditions``, or
    None when the query can match nothing (a phone-style query with fewer
    than 4 digits). Shared by the customer list and the dues list."""
    name_query, phone_digits = _parse_search(search)
    if search and search.strip() and not name_query and not phone_digits:
        return None
    return {
        "name_query": name_query,
        "phone_digits": phone_digits,
        "registration_key": normalize(name_query)
        if name_query and looks_like_registration(name_query)
        else None,
        # Employees find owners only of vehicles they may see.
        "vehicles_visible_to": viewer.id
        if viewer is not None and viewer.role != "admin"
        else None,
    }


def get_customer(
    db: Session, customer_id: int, viewer: User | None = None
) -> CustomerRead:
    customer = repo.get_customer(db, customer_id)
    if customer is None:
        raise NotFoundError("Customer not found.")
    return _read(db, customer, viewer)


def list_customers(
    db: Session,
    *,
    page: int,
    page_size: int,
    search: str | None = None,
    viewer: User | None = None,
) -> CustomerListResponse:
    filters = search_filters(search, viewer)
    if filters is None:
        # A phone-style query with fewer than 4 digits matches nothing.
        return CustomerListResponse(
            items=[], total=0, page=page, page_size=page_size, total_pages=0
        )
    customers, total = repo.list_customers(
        db, offset=(page - 1) * page_size, limit=page_size, **filters
    )
    # One query for the whole page.
    balances = _balances(db, customers, viewer)
    return CustomerListResponse(
        items=[_summary(c, balances) for c in customers],
        total=total,
        page=page,
        page_size=page_size,
        total_pages=math.ceil(total / page_size) if total else 0,
    )


def create_customer(db: Session, data: CustomerCreate, actor: User) -> CustomerCreated:
    """Check first (owner decision 2026-11-29): a possible duplicate is not
    created unless ``allow_duplicate`` says staff checked it.

    The check and the insert are serialised per name and per phone number,
    so two counters entering the same person at once cannot both pass."""
    phone_last10 = digits(data.phone or "")[-10:] or None
    # Same normalisation as the duplicate query (spaces collapsed, lower).
    keys = [f"customer-name:{' '.join(data.name.split()).lower()}"]
    if phone_last10:
        keys.append(f"customer-phone:{phone_last10}")
    for key in sorted(keys):
        db.execute(select(func.pg_advisory_xact_lock(func.hashtext(key))))
    found = repo.find_possible_duplicates(
        db,
        name=data.name,
        phone_last10=phone_last10,
        exclude_id=0,
        limit=MAX_DUPLICATES_SHOWN + 1,
    )
    duplicates, more = found[:MAX_DUPLICATES_SHOWN], len(found) > MAX_DUPLICATES_SHOWN
    if duplicates and not data.allow_duplicate:
        balances = _balances(db, duplicates, actor)
        summaries = [_summary(c, balances) for c in duplicates]  # before the rollback
        db.rollback()
        raise PossibleDuplicateCustomer(summaries)
    customer = repo.add_customer(
        db,
        Customer(
            name=data.name,
            phone=data.phone,
            email=str(data.email).lower() if data.email else None,
            address=data.address,
            notes=data.notes,
        ),
    )
    audit_service.record(
        db,
        action="customer_created",
        entity_type="customer",
        entity_id=customer.id,
        user_id=actor.id,
        # Created although it may duplicate these, after staff confirmed.
        details={
            "confirmed_despite_duplicates": [c.id for c in duplicates],
            **({"more_not_listed": True} if more else {}),
        }
        if duplicates
        else None,
    )
    balances = _balances(db, duplicates, actor)
    db.commit()
    return CustomerCreated(
        # A new customer has no jobs, so owes nothing.
        customer=CustomerRead.model_validate(customer),
        possible_duplicates=[_summary(c, balances) for c in duplicates],
    )


def update_customer(
    db: Session, customer_id: int, data: CustomerUpdate, actor: User
) -> CustomerRead:
    customer = repo.get_customer(db, customer_id)
    if customer is None:
        raise NotFoundError("Customer not found.")
    changes = data.model_dump(exclude_unset=True)
    if changes.get("email"):
        changes["email"] = str(changes["email"]).lower()
    changed = {k: v for k, v in changes.items() if getattr(customer, k) != v}
    for field, value in changed.items():
        setattr(customer, field, value)
    if changed:
        audit_service.record(
            db,
            action="customer_updated",
            entity_type="customer",
            entity_id=customer.id,
            user_id=actor.id,
            details={"fields": sorted(changed)},
        )
    db.commit()
    return _read(db, customer, actor)
