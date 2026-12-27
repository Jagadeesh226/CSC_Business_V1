"""The Goa electricity payment site in headless Chromium
(ELECTRICITY_PROVIDER=goa).

Mapped on 27 Dec 2026. On goaelectricity.gov.in/pay-online the "HDFC Bank"
choice opens https://solutions.razorpay.com/zatanna/ged ("Payment
Details"): no sign-in and no CAPTCHA. A box "Enter Contract Account" (11
digits) and a SEARCH button; pressing it makes the page ask its own server
(``POST .../webExecutor/execute/<id>``) and fill in the boxes below from the
JSON answer, which is read here (``electricity.read_answer``).

One page is opened for each search a person asks for, and closed again.
SEARCH is the only button ever pressed: nothing is paid. The browser may
reach only razorpay.com hosts, and never a private address. The answer
holds a person's details, so nothing of it is ever logged.
"""

import logging
from collections.abc import Callable

from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import sync_playwright

from app.services.integration.challan_site import RequestGuard
from app.services.integration.electricity import (
    NOT_RESPONDED,
    PAGE_CHANGED,
    ElectricitySiteError,
    FoundBill,
    read_answer,
)

log = logging.getLogger(__name__)

ENTRY_URL = "https://solutions.razorpay.com/zatanna/ged"
ALLOWED_HOSTS = ("razorpay.com",)
ACCOUNT_BOX = "input[placeholder='Enter Contract Account']"
SEARCH_BUTTON = "input[type='button'][value='SEARCH'], button:text-is('SEARCH')"
ANSWER_PATH = "/webExecutor/execute/"
# Together well inside the task's two minutes.
PAGE_TIMEOUT_MS = 30_000
ANSWER_TIMEOUT_MS = 35_000
STEP_TIMEOUT_MS = 10_000
NO_BROWSER = (
    "The browser for the electricity site did not start. Ask the admin to "
    "check the background worker."
)


class GoaElectricityProvider:
    name = "goa"

    def __init__(
        self,
        *,
        handle: Callable | None = None,
        page_timeout_ms: int = PAGE_TIMEOUT_MS,
        answer_timeout_ms: int = ANSWER_TIMEOUT_MS,
    ) -> None:
        """``handle`` answers the page's requests in tests; by default they
        go out, to the allowed hosts only."""
        self._handle = handle or RequestGuard(ALLOWED_HOSTS, site="Electricity").handle
        self.page_timeout_ms = page_timeout_ms
        self.answer_timeout_ms = answer_timeout_ms

    def find(self, contract_account: str) -> FoundBill:
        # Each background task has its own thread, and Playwright belongs to
        # the thread that started it: so a browser of its own, always closed.
        with sync_playwright() as playwright:
            try:
                browser = playwright.chromium.launch(
                    headless=True, args=["--disable-dev-shm-usage"]
                )
            except PlaywrightError as exc:
                log.error("Chromium did not start (%s).", type(exc).__name__)
                raise ElectricitySiteError(NO_BROWSER) from None
            try:
                answer = self._search(browser, contract_account)
            except PlaywrightError as exc:
                log.warning("Electricity site step failed (%s).", type(exc).__name__)
                raise ElectricitySiteError(NOT_RESPONDED) from None
            finally:
                browser.close()
        return read_answer(answer, contract_account)

    def _search(self, browser, contract_account: str):
        context = browser.new_context(
            locale="en-IN",
            viewport={"width": 1280, "height": 900},
            accept_downloads=False,
            service_workers="block",
        )
        context.set_default_timeout(STEP_TIMEOUT_MS)
        context.route("**/*", self._handle)
        page = context.new_page()
        page.goto(ENTRY_URL, wait_until="commit", timeout=self.page_timeout_ms)
        box = page.locator(ACCOUNT_BOX).first
        box.wait_for(state="visible", timeout=self.page_timeout_ms)
        box.fill(contract_account)
        with page.expect_response(
            lambda r: ANSWER_PATH in r.url and r.request.method == "POST",
            timeout=self.answer_timeout_ms,
        ) as answered:
            page.locator(SEARCH_BUTTON).first.click()
        response = answered.value
        if not response.ok:
            log.warning("Electricity site answered HTTP %s.", response.status)
            raise ElectricitySiteError(NOT_RESPONDED)
        try:
            return response.json()
        except ValueError:
            raise ElectricitySiteError(PAGE_CHANGED) from None
