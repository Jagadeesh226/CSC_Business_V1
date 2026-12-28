"""A centre whose clock a test can set, for the targets, the leaderboard and
the additional incentive (25 Dec 2026). Jobs are finished and opened again through the real
API; only the time of day is pretended. Every name here is fake."""

import itertools
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient
from sqlalchemy import select, text

from app.models import JobCredit, ServiceCategory, User
from app.services import (
    cost_service,
    credit_service,
    dashboard_service,
    pay_service,
    performance_service,
    profit_service,
    report_service,
    target_service,
)

API = "/api/v1"
PERFORMANCE = f"{API}/performance"
IST = ZoneInfo("Asia/Kolkata")
_numbers = itertools.count(1)


@dataclass
class Person:
    user: User
    client: TestClient

    @property
    def id(self) -> int:
        return self.user.id


def ok(response, status=200):
    assert response.status_code == status, response.text
    return response.json()


class Centre:
    def __init__(
        self,
        admin_client,
        db,
        make_user,
        make_client,
        make_customer,
        make_service,
        monkeypatch,
    ):
        self.admin = admin_client
        self.db = db
        self._make_user = make_user
        self._make_client = make_client
        self.make_customer = make_customer
        self.make_service = make_service
        self.now = datetime(2026, 12, 16, 11, 0, tzinfo=IST)
        self.service = make_service(name="PAN card")
        monkeypatch.setattr(credit_service, "_now", lambda _db: self.now)
        for module in (
            performance_service,
            pay_service,
            target_service,
            dashboard_service,
            report_service,
            profit_service,
            cost_service,
        ):
            monkeypatch.setattr(module, "business_today", lambda _db: self.today)

    @property
    def today(self) -> date:
        return self.now.astimezone(IST).date()

    def at(self, when: str) -> None:
        """'2026-11-30 17:00', the time in India."""
        self.now = datetime.fromisoformat(when).replace(tzinfo=IST)

    def employee(self, name: str, joined: str = "2026-01-01") -> Person:
        user = self._make_user("employee", name=name)
        user.created_at = datetime.fromisoformat(joined).replace(tzinfo=UTC)
        self.db.flush()
        return Person(user, self._make_client(user))

    def department(self, name: str):
        """A department with one service of its own."""
        n = next(_numbers)
        category = ServiceCategory(name=name, code=f"DEPT-{n}", sort_order=n)
        self.db.add(category)
        self.db.flush()
        service = self.make_service(name=f"{name} service")
        service.category_id = category.id
        self.db.flush()
        return service

    # ---------- jobs, through the API ----------

    def job(self, *people: Person, service=None, customer=None) -> int:
        """A pending job made by the admin and given to ``people``."""
        made = ok(
            self.admin.post(
                f"{API}/jobs",
                json={
                    "customer_id": (customer or self.make_customer()).id,
                    "service_id": (service or self.service).id,
                    "title": "PAN card application",
                },
            ),
            201,
        )
        for person in people:
            self.assign(made["id"], person)
        return made["id"]

    def assign(self, job_id: int, person: Person) -> None:
        ok(
            self.admin.post(
                f"{API}/jobs/{job_id}/assignments", json={"user_id": person.id}
            ),
            201,
        )

    def take_off(self, job_id: int, person: Person) -> None:
        ok(self.admin.delete(f"{API}/jobs/{job_id}/assignments/{person.id}"))

    def _status(self, client: TestClient, job_id: int, status: str) -> None:
        ok(client.post(f"{API}/jobs/{job_id}/status", json={"status": status}))

    def finish(self, job_id: int, by: Person | None = None) -> None:
        self._status(by.client if by else self.admin, job_id, "completed")

    def reopen(self, job_id: int, by: Person | None = None) -> None:
        self._status(by.client if by else self.admin, job_id, "pending")

    def finished_job(self, person: Person, **job) -> int:
        job_id = self.job(person, **job)
        self.finish(job_id, by=person)
        return job_id

    # ---------- many finished jobs at once ----------

    def finished(
        self, person: Person, day: str, jobs: int, *, customer=None, service=None
    ) -> None:
        """``jobs`` finished jobs on a day, straight into the database."""
        noon = datetime.fromisoformat(f"{day} 12:00").replace(tzinfo=IST)
        customer = customer or self.make_customer()
        ids = self.db.scalars(
            text(
                "INSERT INTO jobs (job_number, customer_id, service_id, title, status) "
                "SELECT :prefix || n, :customer, :service, 'Many at once', 'completed' "
                "FROM generate_series(1, :jobs) n RETURNING id"
            ),
            {
                "prefix": f"CSC-M{next(_numbers)}-",
                "customer": customer.id,
                "service": (service or self.service).id,
                "jobs": jobs,
            },
        ).all()
        self.db.execute(
            text(
                "INSERT INTO job_assignments (job_id, user_id, assigned_by) "
                "SELECT unnest(CAST(:ids AS int[])), :user, :user"
            ),
            {"ids": ids, "user": person.id},
        )
        self.db.add_all(
            JobCredit(
                job_id=job_id,
                user_id=person.id,
                as_employee=True,
                counted_at=noon + timedelta(seconds=n),
            )
            for n, job_id in enumerate(ids)
        )
        self.db.flush()

    # ---------- what the app says ----------

    def credit(self, job_id: int) -> JobCredit | None:
        return self.db.scalar(
            select(JobCredit)
            .where(JobCredit.job_id == job_id)
            .execution_options(populate_existing=True)
        )

    def overview(self, month: str | None = None) -> dict:
        params = {"month": month} if month else {}
        return ok(self.admin.get(f"{PERFORMANCE}/employees", params=params))

    def status(self, person: Person, month: str | None = None) -> dict:
        everyone = {e["user"]["id"]: e for e in self.overview(month)["employees"]}
        return everyone[person.id]

    def page(self, person: Person, month: str | None = None, viewer=None) -> dict:
        params = {"month": month} if month else {}
        return ok(
            (viewer or self.admin).get(
                f"{PERFORMANCE}/employees/{person.id}", params=params
            )
        )

    def per_day(self, person: Person, month: str) -> dict[str, int]:
        """Days with finished jobs in a month."""
        return {
            d["day"]: d["completed"]
            for d in self.page(person, month)["days"]
            if d["completed"]
        }

    def board(self, period: str = "today", viewer=None) -> dict:
        return ok(
            (viewer or self.admin).get(
                f"{PERFORMANCE}/leaderboard", params={"period": period}
            )
        )

    def set_targets(self, daily=20, monthly=500, amount=None, extra=None, **more):
        return self.admin.put(
            f"{PERFORMANCE}/targets",
            json={
                "applies_from": more.get("applies_from", "this_month"),
                "daily_target": daily,
                "monthly_target": monthly,
                "bonus_amount": amount,
                "extra_per_job": extra,
            },
        )

    def set_amounts(self, per_job: dict, daily=20, monthly=500, **more):
        """``per_job``: service -> the amount for a job of its department."""
        return self.admin.put(
            f"{PERFORMANCE}/targets",
            json={
                "applies_from": more.get("applies_from", "this_month"),
                "daily_target": daily,
                "monthly_target": monthly,
                "job_amounts": [
                    {"category_id": service.category_id, "amount": amount}
                    for service, amount in per_job.items()
                ],
            },
        )

    def give(self, person: Person, month: str, amount="2000", **more):
        return self.admin.post(
            f"{PERFORMANCE}/employees/{person.id}/bonus",
            json={"month": month, "amount": amount, **more},
        )

    # ---------- salary and pay ----------

    def set_salary(self, person: Person, amount: str, month="2026-12", viewer=None):
        return (viewer or self.admin).put(
            f"{PERFORMANCE}/employees/{person.id}/salary",
            json={"month": month, "amount": amount},
        )

    def pay(self, person: Person, total: str, month="2026-12", viewer=None, **more):
        return (viewer or self.admin).post(
            f"{PERFORMANCE}/employees/{person.id}/pay",
            json={"month": month, "total": total, **more},
        )

    def undo_pay(self, pay_id: int, reason="Mistake", viewer=None):
        return (viewer or self.admin).post(
            f"{PERFORMANCE}/pays/{pay_id}/cancel", json={"reason": reason}
        )
