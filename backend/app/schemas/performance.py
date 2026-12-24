"""Targets, leaderboard, employees' status and bonuses (25 Dec 2026).

"Completed" always means finished jobs that count now: one job counts once,
for one person, on the centre's calendar (India). Pending and cancelled jobs
never count. A month is written "2026-12"."""

from datetime import date, datetime
from decimal import Decimal
from enum import StrEnum
from typing import Annotated

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from app.schemas.fee import Amount
from app.schemas.job import AssigneeRef, JobRead, Reason

MONTH_PATTERN = r"^20\d{2}-(0[1-9]|1[0-2])$"
Month = Annotated[str, StringConstraints(pattern=MONTH_PATTERN)]


# ---------- targets ----------


class Targets(BaseModel):
    """The targets and the bonus of one month."""

    month: str
    daily_target: int
    monthly_target: int
    # For reaching the monthly target; null until an admin sets it.
    bonus_amount: Decimal | None
    # Added for every job above the monthly target; null when not used.
    extra_per_job: Decimal | None


class TargetsRead(BaseModel):
    this_month: Targets
    # Only when an admin set something else from next month on.
    next_month: Targets | None
    # Who last changed this month's targets; null while they are the app's own.
    updated_by: AssigneeRef | None
    updated_at: datetime | None


class TargetsFrom(StrEnum):
    THIS_MONTH = "this_month"
    NEXT_MONTH = "next_month"


class TargetsUpdate(BaseModel):
    """Replaces the targets from this or next month on. Months that are over
    keep the targets they had."""

    model_config = ConfigDict(extra="forbid")

    applies_from: TargetsFrom
    daily_target: Annotated[int, Field(ge=1, le=1000)]
    monthly_target: Annotated[int, Field(ge=1, le=30000)]
    bonus_amount: Amount | None = None
    extra_per_job: Amount | None = None

    @model_validator(mode="after")
    def they_fit_together(self) -> "TargetsUpdate":
        if self.monthly_target < self.daily_target:
            raise ValueError("The monthly target cannot be below the daily target.")
        if self.extra_per_job is not None and self.bonus_amount is None:
            raise ValueError("Set the bonus before the extra for each job.")
        return self


# ---------- bonuses ----------


class BonusRead(BaseModel):
    """A bonus an admin gave. A record only: the app moves no money."""

    id: int
    user: AssigneeRef
    month: str
    # As they were when it was given.
    completed_jobs: int
    monthly_target: int
    calculated_amount: Decimal | None
    amount: Decimal
    note: str | None
    given_by: AssigneeRef
    given_at: datetime
    # Set when an admin undid it.
    cancelled_at: datetime | None
    cancelled_by: AssigneeRef | None
    cancel_reason: str | None


class BonusStatus(StrEnum):
    NOT_REACHED = "not_reached"  # still below the monthly target
    DUE = "due"  # reached: an admin can give it
    GIVEN = "given"


class BonusState(BaseModel):
    status: BonusStatus
    # Completed jobs still missing to the monthly target.
    jobs_to_go: int
    # What the rule works out once the target is reached; null before that
    # and while no bonus amount is set.
    calculated_amount: Decimal | None
    bonus: BonusRead | None


BonusNote = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]


class BonusCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    month: Month
    amount: Amount
    # Shown to the employee with the bonus.
    note: BonusNote | None = None


class BonusCancel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Reason


# ---------- leaderboard and own progress ----------


class LeaderboardPeriod(StrEnum):
    TODAY = "today"
    THIS_MONTH = "this_month"
    LAST_MONTH = "last_month"


class LeaderboardEntry(BaseModel):
    user: AssigneeRef
    # 1 is the gold star, 2 silver, 3 bronze. Equal numbers share a place;
    # null without a completed job.
    place: int | None
    completed: int
    # The day's target (today) or the month's target reached.
    target_met: bool
    # Days of the month in first place (days that are over).
    gold_stars: int


class DayWinners(BaseModel):
    day: date
    completed: int
    users: list[AssigneeRef]


class Leaderboard(BaseModel):
    period: LeaderboardPeriod
    as_of: date
    date_from: date
    date_to: date
    # Per person: the daily target for today, otherwise the monthly target.
    target: int
    items: list[LeaderboardEntry]
    # Who won the last gold star (only with period=today).
    last_winners: DayWinners | None


class MonthResult(BaseModel):
    month: str
    completed: int
    monthly_target: int
    bonus: BonusState


class MyPerformance(BaseModel):
    """The signed-in person's own progress."""

    as_of: date
    # Days left in the month, today included.
    days_left: int
    targets: Targets
    completed_today: int
    completed_this_month: int
    target_days: int
    gold_stars: int
    bonus: BonusState
    last_month: MonthResult


# ---------- every employee (admins) ----------


class EmployeeStatus(BaseModel):
    user: AssigneeRef
    # False: left, or is an admin now; their finished jobs of the month stay.
    is_active: bool
    # Null when the month shown is over.
    completed_today: int | None
    completed: int
    place: int | None
    # Days on which the daily target was reached, of the days worked.
    target_days: int
    days_worked: int
    gold_stars: int
    last_finished_at: datetime | None
    # Now, whatever month is shown.
    pending: int
    overdue: int
    follow_ups_due: int
    bonus: BonusState


class BonusDue(BaseModel):
    user: AssigneeRef
    month: str
    completed: int
    monthly_target: int
    calculated_amount: Decimal | None


class EmployeesOverview(BaseModel):
    as_of: date
    month: str
    # Days left in the month, today included; null when it is over.
    days_left: int | None
    targets: Targets
    employees: list[EmployeeStatus]
    # Reached the target this month or last month, bonus not given yet.
    bonuses_due: list[BonusDue]


class DayCount(BaseModel):
    day: date
    completed: int


class JobCheck(StrEnum):
    """Counted jobs an admin may want to look at before giving a bonus."""

    # The same service for the same customer (and vehicle, if the job is for
    # one) more than once in the month.
    REPEATED = "repeated"
    # No fee was entered and nothing was paid.
    NO_FEES = "no_fees"


class EmployeeAdminDetails(BaseModel):
    """Only for admins."""

    # Payments they recorded in the month: money received, not profit.
    collected: Decimal
    repeated_jobs: int
    jobs_without_fees: int


class EmployeePerformance(EmployeeStatus):
    as_of: date
    month: str
    days_left: int | None
    targets: Targets
    # Every day of the month up to today.
    days: list[DayCount]
    # Finished jobs of the month that are open again, so not counted.
    open_again: int
    # Null for an employee looking at their own page.
    admin: EmployeeAdminDetails | None


class CountedJob(BaseModel):
    job: JobRead
    # When it counts: the first time it was finished (see the rules).
    counted_at: datetime
    # The same service for the same customer (and vehicle) more than once
    # this month.
    # Null for an employee looking at their own page.
    repeated: bool | None


class CountedJobPage(BaseModel):
    items: list[CountedJob]
    total: int
    page: int
    page_size: int
    total_pages: int
