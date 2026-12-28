from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field

from app.schemas.cost import CostRead
from app.schemas.job import AssigneeRef
from app.schemas.payment import PaymentMethod

COLLECTIONS_NOTE = (
    "Money received from customers in this period, as it stands now. A payment "
    "that was later voided is not counted on the day it was received; it is "
    "shown separately as voided. Voids made during this period are also shown, "
    'so each day\'s cash count can be explained. "Received by" is the person '
    "who recorded the payment. This is collections, not profit: it includes "
    "department fees and third-party costs passed on, and the centre's own "
    "costs are not taken off."
)


class CollectionsMethodTotal(BaseModel):
    method: PaymentMethod
    count: int
    total: Decimal


class CollectionsDay(BaseModel):
    date: date
    count: int
    total: Decimal
    by_method: list[CollectionsMethodTotal]


class CollectionsReceiverTotal(BaseModel):
    # Who took the money (for counting the cash drawer).
    received_by: AssigneeRef | None
    count: int
    total: Decimal


class CollectionsVoided(BaseModel):
    count: int
    total: Decimal


class CollectionsReport(BaseModel):
    # Always "Collections": this report is never profit.
    label: Literal["Collections"] = Field(...)
    note: str = Field(...)
    # Inclusive, in the centre's calendar (Asia/Kolkata).
    date_from: date
    date_to: date
    count: int
    total: Decimal
    by_method: list[CollectionsMethodTotal]
    by_day: list[CollectionsDay]
    by_receiver: list[CollectionsReceiverTotal]
    # Payments received in the period and voided since (not in the total).
    voided: CollectionsVoided
    # Voids made during the period, whenever the payment was received:
    # money handed back or a mistake corrected on these days.
    voids_in_period: CollectionsVoided


BILLING_NOTE = (
    "Jobs opened in this period, cancelled jobs left out. Billed is the total "
    "of their fees as they stand now. Received is what has been paid on those "
    "jobs so far, whenever it was paid, not counting voided payments. "
    "Billed = received + pending − overpaid. Pending counts only what is "
    "still owed; overpaid shows money taken above the fees (after a fee was "
    "lowered). Later fee changes, payments or cancellations change past "
    "periods. This is billing, not profit."
)


class BillingDay(BaseModel):
    # The day the jobs were opened (centre's calendar).
    date: date
    billed: Decimal
    received: Decimal
    pending: Decimal
    # Paid above the fees (after a fee was lowered); never negative.
    # billed = received + pending - overpaid.
    overpaid: Decimal
    job_count: int


class BillingReport(BaseModel):
    note: str = Field(...)
    # Inclusive, in the centre's calendar (Asia/Kolkata).
    date_from: date
    date_to: date
    billed: Decimal
    received: Decimal
    pending: Decimal
    # Paid above the fees (after a fee was lowered); never negative.
    # billed = received + pending - overpaid.
    overpaid: Decimal
    job_count: int
    jobs_with_balance: int
    by_day: list[BillingDay]


class ProfitAmounts(BaseModel):
    """Of a day or of the whole period:

    gross_profit = collected - department_fees
    profit = gross_profit - salaries - incentives - other_costs

    A profit below zero is a loss."""

    # Money received from customers, voided payments left out.
    collected: Decimal
    # The part of it that is the department's: money received on a job covers
    # its department fee first.
    department_fees: Decimal
    gross_profit: Decimal
    # A month's salary counts a little each day. Once a month is paid, what
    # was paid counts.
    salaries: Decimal
    # Additional incentive and extra money, once paid; spread like the salary.
    incentives: Decimal
    other_costs: Decimal
    profit: Decimal


class ProfitDay(ProfitAmounts):
    date: date


class EmployeeCost(BaseModel):
    user: AssigneeRef
    # Days in the period that their salary counts for.
    days: int
    salary: Decimal
    incentives: Decimal


class SalaryMissing(BaseModel):
    """An employee who worked here in the period without a salary set."""

    user: AssigneeRef
    # The months it is missing in, as "2026-12".
    months: list[str]


class CostInPeriod(BaseModel):
    cost: CostRead
    # What of it counts in the period.
    amount: Decimal


class ProfitReport(ProfitAmounts):
    # Inclusive, in the centre's calendar (Asia/Kolkata).
    date_from: date
    date_to: date
    # The last day that is counted: costs of days still to come are left out.
    # Null when the whole period is still to come.
    counted_to: date | None
    # Payments in ``collected``.
    payment_count: int
    # Every day up to ``counted_to``.
    by_day: list[ProfitDay]
    by_employee: list[EmployeeCost]
    salary_missing: list[SalaryMissing]
    costs: list[CostInPeriod]
