"""The challan runner: keeps e-Challan browser pages open between requests.

A check needs one browser page from "show the CAPTCHA" until "read the
result", across separate HTTP requests that may reach different API
processes. So the pages live here, in the background worker, in ONE thread
(Playwright's sync API must stay on the thread that started it). Requests
and the runner meet in the database:

- the API adds a ``starting`` check; a runner claims it (``runner_id``,
  ``FOR UPDATE SKIP LOCKED``, so several workers never share one), opens
  the site and saves the CAPTCHA picture (``waiting_captcha``);
- the API saves the person's answer (``checking``); the runner owning the
  page types it in and saves the result, or a new CAPTCHA after a wrong
  answer (3 tries);
- a heartbeat thread keeps the runner's leases fresh, but only while the
  runner thread shows progress. If the worker dies or the thread is stuck,
  the lease runs out and the check is failed ("interrupted") by whoever
  looks next; every open check also has an absolute deadline
  (challan_service). A runner stuck for long asks the worker to stop, so
  its supervisor starts a fresh one;
- while one check's pictures are read, other checks' answers and new
  CAPTCHA requests are served between rows.

Unanswered CAPTCHAs expire after 5 minutes and their pages are closed.
The browser is shut down after a few idle minutes to free memory.
"""

import logging
import os
import secrets
import socket
import threading
import time
from collections.abc import Callable
from contextlib import AbstractContextManager
from datetime import timedelta
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import ChallanCheck, ChallanCheckItem, ChallanPicture
from app.repositories import challan_repository as repo
from app.services import challan_service
from app.services.integration.challan import (
    ChallanProvider,
    ChallanResult,
    ChallanSession,
    ChallanSiteError,
)

log = logging.getLogger("app.challan_runner")

LEASE = timedelta(seconds=90)
HEARTBEAT_SECONDS = 20.0
# No progress for this long: leases are no longer renewed.
STALL_SECONDS = 240.0
# No progress for this long: the worker is asked to stop (and is restarted).
STUCK_SECONDS = 600.0
SWEEP_SECONDS = 5.0  # how often the runner ends overdue checks
IDLE_BROWSER_SECONDS = 300.0
UNEXPECTED = "The e-Challan check failed unexpectedly. Please try again."
WRONG_CAPTCHA = "The CAPTCHA was wrong. Please type the new one."
TOO_MANY_WRONG = "The CAPTCHA was wrong 3 times. Please start a new check."

SessionScope = Callable[[], AbstractContextManager[Session]]


def _content_type(data: bytes) -> str | None:
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    return None


def _safe_message(text: str | None) -> str | None:
    if not text:
        return None
    return " ".join(text.split())[:300]


class ChallanRunner:
    def __init__(
        self,
        session_scope: SessionScope,
        provider: ChallanProvider,
        *,
        runner_id: str | None = None,
        max_open: int = 3,
        on_stuck: Callable[[], None] | None = None,
    ) -> None:
        self._scope = session_scope
        self._on_stuck = on_stuck
        self._last_progress = time.monotonic()
        self._stuck_reported = False
        self._last_sweep = 0.0
        self._busy: set[int] = set()
        self.provider = provider
        self.runner_id = runner_id or (
            f"{socket.gethostname()[:60]}:{os.getpid()}:{secrets.token_hex(3)}"
        )
        self.max_open = max_open
        self.pages: dict[int, ChallanSession] = {}
        self._idle_since: float | None = time.monotonic()
        self._browser_used = False

    # ---------- one pass ----------

    def progress(self) -> None:
        self._last_progress = time.monotonic()

    def stalled_for(self) -> float:
        return time.monotonic() - self._last_progress

    def step(self) -> int:
        """Do all pending work once. Returns how many actions were taken."""
        self.progress()
        done = 0
        with self._scope() as db:
            if time.monotonic() - self._last_sweep >= SWEEP_SECONDS:
                challan_service.end_overdue(db)
                self._last_sweep = time.monotonic()
            repo.renew_leases(db, self.runner_id, LEASE)
            db.commit()
            open_ids = {c.id for c in repo.owned_open(db, self.runner_id)}
        self._close_pages(set(self.pages) - open_ids)
        done += self._start_new()
        done += self._work()
        self._maybe_stop_browser()
        return done

    def renew(self) -> bool:
        """Called by the heartbeat thread. Leases are renewed only while
        the runner thread makes progress; returns whether they were."""
        stalled = self.stalled_for()
        if stalled >= STALL_SECONDS:
            log.error("Challan runner shows no progress for %.0f s.", stalled)
            if stalled >= STUCK_SECONDS and not self._stuck_reported:
                self._stuck_reported = True
                if self._on_stuck is not None:
                    log.error("Challan runner is stuck; stopping the worker.")
                    self._on_stuck()
            return False
        with self._scope() as db:
            repo.renew_leases(db, self.runner_id, LEASE)
            db.commit()
        return True

    def _close_pages(self, check_ids: set[int]) -> None:
        for check_id in check_ids:
            page = self.pages.pop(check_id, None)
            if page is not None:
                try:
                    page.close()
                except Exception as exc:  # noqa: BLE001
                    log.warning("Page close failed (%s).", type(exc).__name__)

    def _start_new(self) -> int:
        opened = 0
        while len(self.pages) < self.max_open:
            with self._scope() as db:
                # One at a time: a claimed check is opened at once (its
                # deadline runs from the claim).
                claimed = repo.claim_starting(db, self.runner_id, 1, LEASE)
                pending = [(c.id, c.registration_key) for c in claimed]
                db.commit()
            if not pending:
                break
            for check_id, registration in pending:
                self._open(check_id, registration)
            opened += len(pending)
        return opened

    def _open(self, check_id: int, registration: str) -> None:
        self._browser_used = True
        self._idle_since = None
        try:
            page = self.provider.open(registration)
            png = page.captcha()
        except ChallanSiteError as exc:
            self._finish(check_id, "failed", message=str(exc))
            return
        except Exception as exc:  # noqa: BLE001
            log.error(
                "Challan check %s did not open (%s).", check_id, type(exc).__name__
            )
            self._finish(check_id, "failed", message=UNEXPECTED)
            return
        self.progress()
        self.pages[check_id] = page
        if not self._save_captcha(check_id, png, from_status="starting"):
            self._close_pages({check_id})

    def _next_work(self, handled: set[int]):
        """The next owned check needing work, read fresh each time (another
        may have been served meanwhile between rows)."""
        with self._scope() as db:
            for c in repo.needing_work(db, self.runner_id):
                if c.id not in handled and c.id not in self._busy:
                    return c.id, c.status, c.captcha_answer, c.tries
        return None

    def _work(self, nested: bool = False) -> int:
        handled: set[int] = set()
        while (todo := self._next_work(handled)) is not None:
            check_id, status, answer, tries = todo
            handled.add(check_id)
            self.progress()
            page = self.pages.get(check_id)
            if page is None:
                # Owned but no page (should not happen): end it cleanly.
                self._finish(check_id, "failed", message=UNEXPECTED)
                continue
            self._busy.add(check_id)
            try:
                if status == "checking":
                    self._submit(check_id, page, answer, tries, nested)
                else:
                    png = page.new_captcha()
                    self._save_captcha(check_id, png, from_status="waiting_captcha")
            except ChallanSiteError as exc:
                self._finish(check_id, "failed", message=str(exc))
            except Exception as exc:  # noqa: BLE001 - one check must not stop others
                log.error("Challan check %s failed (%s).", check_id, type(exc).__name__)
                self._finish(check_id, "failed", message=UNEXPECTED)
            finally:
                self._busy.discard(check_id)
                self.progress()
        return len(handled)

    def _between(self) -> None:
        """Between challan rows of one check: serve the others (one level
        deep: their own picture reading does not serve others again)."""
        self.progress()
        try:
            self._work(nested=True)
        except Exception as exc:  # noqa: BLE001 - the outer check goes on
            log.error("Challan runner error between rows (%s).", type(exc).__name__)
        self.progress()

    def _submit(
        self,
        check_id: int,
        page: ChallanSession,
        answer: str,
        tries: int,
        nested: bool = False,
    ):
        result = page.submit(answer, between=None if nested else self._between)
        self.progress()
        log.info("Challan check %s: %s.", check_id, result.outcome)
        if result.outcome == "wrong_captcha":
            if tries >= challan_service.MAX_TRIES:
                self._finish(check_id, "failed", message=TOO_MANY_WRONG)
                return
            self._save_captcha(
                check_id, page.captcha(), from_status="checking", message=WRONG_CAPTCHA
            )
        elif result.outcome == "no_records":
            self._finish(check_id, "no_records", result=result)
        elif result.outcome == "found":
            self._finish(check_id, "done", result=result)
        else:
            self._finish(
                check_id,
                "failed",
                message=_safe_message(result.message)
                or "The e-Challan website could not complete the check.",
            )

    # ---------- saving ----------

    def _save_captcha(
        self,
        check_id: int,
        png: bytes,
        *,
        from_status: str,
        message: str | None = None,
    ) -> bool:
        with self._scope() as db:
            check = db.get(ChallanCheck, check_id, with_for_update=True)
            if (
                check is None
                or check.runner_id != self.runner_id
                or check.status != from_status
            ):
                db.rollback()
                return False  # expired or ended meanwhile
            now = db.scalar(select(func.clock_timestamp()))
            check.status = "waiting_captcha"
            check.captcha_png = png
            check.captcha_version += 1
            check.captcha_at = now
            check.captcha_answer = None
            check.refresh_requested = False
            if message is not None or from_status != "waiting_captcha":
                check.message = message
            check.updated_at = now
            db.commit()
        return True

    def _finish(
        self,
        check_id: int,
        status: str,
        *,
        message: str | None = None,
        result: ChallanResult | None = None,
    ) -> None:
        self._close_pages({check_id})
        with self._scope() as db:
            check = db.get(ChallanCheck, check_id, with_for_update=True)
            if check is None or check.status not in (
                "starting",
                "waiting_captcha",
                "checking",
            ):
                db.rollback()
                return
            now = db.scalar(select(func.clock_timestamp()))
            check.status = status
            check.message = message
            check.captcha_png = None
            check.captcha_answer = None
            check.refresh_requested = False
            check.finished_at = now
            check.updated_at = now
            if status in ("done", "no_records"):
                check.checked_at = now
                items = result.items if result and status == "done" else []
                check.total_count = len(items)
                check.total_amount = sum(
                    (i.amount or Decimal(0) for i in items), Decimal("0.00")
                )
                self._save_items(db, check.id, items)
            db.commit()

    def _save_items(self, db: Session, check_id: int, items) -> None:
        for position, found in enumerate(items, start=1):
            pictures = [(p, _content_type(p)) for p in found.pictures]
            pictures = [(p, t) for p, t in pictures if t is not None]
            item = ChallanCheckItem(
                check_id=check_id,
                position=position,
                challan_no=found.challan_no[:60],
                challan_date=found.challan_date,
                state=(found.state or None) and found.state[:20],
                department=found.department,
                office=found.office,
                amount=found.amount,
                status=found.status,
                picture_count=len(pictures),
                payment_kind=found.payment_kind,
                payment_text=(found.payment_text or None) and found.payment_text[:500],
            )
            db.add(item)
            db.flush()
            for n, (data, content_type) in enumerate(pictures, start=1):
                db.add(
                    ChallanPicture(
                        item_id=item.id,
                        position=n,
                        content_type=content_type,
                        data=data,
                    )
                )

    # ---------- browser lifetime ----------

    def _maybe_stop_browser(self) -> None:
        if self.pages:
            self._idle_since = None
            return
        now = time.monotonic()
        if self._idle_since is None:
            self._idle_since = now
        if self._browser_used and now - self._idle_since >= IDLE_BROWSER_SECONDS:
            self.provider.shutdown()
            self._browser_used = False

    def shutdown(self) -> None:
        """Close every page; their checks cannot go on without them."""
        for check_id in list(self.pages):
            try:
                self._finish(
                    check_id, "failed", message=challan_service.INTERRUPTED_MESSAGE
                )
            except Exception as exc:  # noqa: BLE001 - the lease runs out anyway
                log.warning("Check %s not closed (%s).", check_id, type(exc).__name__)
        self._close_pages(set(self.pages))
        self.provider.shutdown()

    # ---------- running in the worker ----------

    def run_forever(self, should_stop: Callable[[], bool], interval: float = 1.0):
        beats = threading.Thread(
            target=self._heartbeats,
            args=(should_stop,),
            name="challan-lease",
            daemon=True,
        )
        beats.start()
        failures = 0
        log.info("Challan runner %s started.", self.runner_id)
        try:
            while not should_stop():
                try:
                    worked = self.step()
                    failures = 0
                except Exception as exc:  # noqa: BLE001 - keep running
                    failures += 1
                    worked = 0
                    log.error("Challan runner error (%s).", type(exc).__name__)
                self._sleep(
                    0.1 if worked else min(interval * 2**failures, 30.0), should_stop
                )
        finally:
            self.shutdown()
            log.info("Challan runner %s stopped.", self.runner_id)

    @staticmethod
    def _sleep(seconds: float, should_stop: Callable[[], bool]) -> None:
        """Sleeps in short slices, so stopping is never held up."""
        deadline = time.monotonic() + seconds
        while not should_stop():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return
            time.sleep(min(0.2, remaining))

    def _heartbeats(self, should_stop: Callable[[], bool]) -> None:
        while not should_stop():
            self._sleep(HEARTBEAT_SECONDS, should_stop)
            if should_stop():
                return
            try:
                self.renew()
            except Exception as exc:  # noqa: BLE001 - tried again shortly
                log.warning("Challan leases not renewed (%s).", type(exc).__name__)


def start_thread(
    session_scope: SessionScope,
    should_stop: Callable[[], bool],
    on_stuck: Callable[[], None] | None = None,
):
    """Run a challan runner beside the worker loop (worker.main).
    ``on_stuck`` stops the worker when the runner hangs for long."""
    from app.core.config import get_settings
    from app.services.integration.challan import make_provider

    settings = get_settings()
    runner = ChallanRunner(
        session_scope,
        make_provider(),
        max_open=settings.challan_max_open,
        on_stuck=on_stuck,
    )
    thread = threading.Thread(
        target=runner.run_forever,
        args=(should_stop,),
        name="challan-runner",
        daemon=True,
    )
    thread.start()
    log.info("e-Challan provider: %s.", settings.challan_provider)
    return thread
