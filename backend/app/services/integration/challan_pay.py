"""From "Pay Now" on the e-Challan site up to the Goa payment page.

Mapped on 24 Dec 2026 with a challan that can be paid online:

1. In the results the challan's tick box (``input.row-checkbox``) is active;
   ticking it enables the "Pay Now" button under the table. A contested
   challan first asks "Choose Payment Option" (pay, or contest in court).
2. Pay Now makes the site create a payment and moves to
   vahan.parivahan.gov.in (eTransPgi): ``paymentID``, ``pgiamount``, the
   gateway list ``payGate``, the terms box ``checkme`` and ``sendSubmit``.
3. For Goa the gateway "ECHALLAN" leads to echallanpg.goa.gov.in
   ("Have e-Challan number?") with the e-Challan number and the amount
   filled in, and another CAPTCHA.

This module stops there, before that CAPTCHA. A person opens the Goa page in
their own browser, types the CAPTCHA, chooses the bank and pays. It is run
only when a person asked for it after reading the terms, never presses
anything twice, and gives up when a page is not as expected or an amount
differs. No money can move in these steps, but the site does record a payment
as started; messages after Pay Now say so.
"""

import logging
import re
import time
from decimal import Decimal
from urllib.parse import urlsplit

from playwright.sync_api import Error as PlaywrightError

from app.services.integration.challan import (
    GOA_PAYMENT_HOST,
    ChallanSiteError,
    PreparedPayment,
    parse_amount,
)

log = logging.getLogger(__name__)

STEP_MS = 10_000
NEXT_PAGE_SECONDS = 45.0  # each move to the next website
TOTAL_SECONDS = 100.0  # all of it: other checks wait meanwhile
# A message with a button to answer; one without is only "please wait".
_ANSWER_POPUP = ".swal2-popup:visible:has(.swal2-confirm:visible)"
_CONTEST_POPUP = ".modern-modal-content:visible"
GATEWAY_HOSTS = ("parivahan.gov.in", "parivahan.nic.in")
MAX_URL = 1000

NOT_PAYABLE = (
    "The e-Challan site no longer offers online payment for this challan. "
    "Please check the challans again."
)
CONTESTED = (
    "The site asks whether to pay this challan or contest it in court. A "
    "person must choose that: please pay on the e-Challan site."
)
NOT_STARTED = "The payment was not started. "
MAYBE_STARTED = (
    "The site may have recorded a payment as started, but nothing was paid. "
    "Check the challans again before trying again."
)
DIFFERENT_AMOUNT = "The payment page shows a different amount. "
PAGE_CHANGED = "The payment page was not as expected. "
TOO_SLOW = "The payment website did not answer in time. "

# Ticks this challan only (every other box is cleared).
_TICK_JS = """
(no) => {
  const root = document.querySelector('.results-table-for-fleet');
  if (!root) return false;
  const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const rows = [...root.querySelectorAll('table tr')].filter((tr) =>
    [...tr.querySelectorAll('td')].some((td) => clean(td.textContent) === no));
  if (rows.length !== 1) return false;
  const tick = rows[0].querySelector('input.row-checkbox');
  if (!tick || tick.disabled) return false;
  for (const other of root.querySelectorAll('input.row-checkbox')) {
    if (other !== tick && other.checked) other.click();
  }
  if (!tick.checked) tick.click();
  return [...root.querySelectorAll('input.row-checkbox')]
    .filter((t) => t.checked).length === 1 && tick.checked;
}
"""
# One enabled, visible button that says exactly "Pay Now", or null.
_FIND_PAY_JS = """
() => {
  const found = [...document.querySelectorAll('button')].filter((b) =>
    /^pay\\s*now$/i.test((b.textContent || '').trim()) && !b.disabled &&
    b.getClientRects().length > 0);
  if (!found.length) return null;
  if (found.length > 1) return 'many';
  document.querySelectorAll('[data-csc-pay]').forEach(
    (b) => b.removeAttribute('data-csc-pay'));
  found[0].setAttribute('data-csc-pay', '1');
  return 'one';
}
"""


def _field(name: str) -> str:
    return f'[name="{name}"]:visible, [id="{name}"]:visible'


def _host_ok(url: str, hosts: tuple[str, ...], allow_file: bool) -> bool:
    parts = urlsplit(url)
    if parts.scheme == "file":
        return allow_file
    host = (parts.hostname or "").lower()
    return parts.scheme == "https" and any(
        host == h or host.endswith("." + h) for h in hosts
    )


class _Steps:
    def __init__(self, session, challan_no: str, amount: Decimal, allow_file: bool):
        self.session = session
        self.page = session.page
        self.challan_no = challan_no
        self.amount = amount
        self.allow_file = allow_file
        self.deadline = time.monotonic() + TOTAL_SECONDS
        self.asked: str | None = None  # a browser question we did not answer

    def _on_dialog(self, dialog) -> None:
        self.asked = " ".join((dialog.message or "").split())[:120]
        dialog.dismiss()

    def run(self) -> PreparedPayment:
        self.page.on("dialog", self._on_dialog)
        try:
            self._tick_and_find_pay_now()
        except PlaywrightError as exc:
            log.warning("e-Challan Pay Now not reached (%s).", type(exc).__name__)
            raise ChallanSiteError(NOT_STARTED + TOO_SLOW) from None
        # From here on the site may have recorded a payment as started.
        try:
            # no_wait_after: the click starts a move to another website.
            self.page.locator("[data-csc-pay]").click(
                timeout=STEP_MS, no_wait_after=True
            )
            self._gateway_page()
            return self._goa_page()
        except PlaywrightError as exc:
            log.warning("e-Challan payment step failed (%s).", type(exc).__name__)
            raise ChallanSiteError(self._why(TOO_SLOW) + MAYBE_STARTED) from None

    def _why(self, otherwise: str) -> str:
        if self.asked:
            return f'The payment website asked: "{self.asked}". '
        return otherwise

    # ---------- the e-Challan site ----------

    def _tick_and_find_pay_now(self) -> None:
        session = self.session
        session.ready_for_payment()
        if not session._eval(_TICK_JS, self.challan_no):
            raise ChallanSiteError(NOT_PAYABLE)
        if session._poll(_FIND_PAY_JS) != "one":
            raise ChallanSiteError(NOT_STARTED + PAGE_CHANGED)

    def _shows(self, selector: str, ms: int) -> bool:
        """wait_for keeps its time limit even when the page is blocked;
        count() and is_visible() do not."""
        try:
            self.page.locator(selector).first.wait_for(state="visible", timeout=ms)
            return True
        except PlaywrightError:
            if self.page.is_closed():
                raise
            return False  # not there, or the page is just changing

    def _wait(self, wanted: str, contest: str = "", popup: str = "") -> None:
        """Until ``wanted`` shows; gives up when the site asks to pay or
        contest, or answers with a message."""
        deadline = min(time.monotonic() + NEXT_PAGE_SECONDS, self.deadline)
        anything = ", ".join(s for s in (wanted, contest, popup) if s)
        while (left := deadline - time.monotonic()) > 0:
            if not self._shows(anything, max(1, int(left * 1000))):
                continue
            if self._shows(wanted, 500):
                return
            if contest and self._shows(contest, 500):
                raise ChallanSiteError(CONTESTED)
            if popup and self._shows(popup, 500):
                raise ChallanSiteError(self._popup_message() + MAYBE_STARTED)
        raise ChallanSiteError(self._why(TOO_SLOW) + MAYBE_STARTED)

    def _popup_message(self) -> str:
        parts = []
        for part in (".swal2-title", ".swal2-html-container, .swal2-content"):
            try:
                text = self.page.locator(part).first.inner_text(timeout=1_000)
                parts.append(" ".join(text.split()))
            except PlaywrightError:
                continue
        return f'The site says: "{" ".join(p for p in parts if p)[:200]}". '

    # ---------- vahan.parivahan.gov.in ----------

    def _check_page(self, hosts: tuple[str, ...]) -> None:
        if not _host_ok(self.page.url, hosts, self.allow_file):
            log.warning("e-Challan payment went to an unexpected website.")
            raise ChallanSiteError(PAGE_CHANGED + MAYBE_STARTED)

    def _check_amount(self, shown: str) -> None:
        if parse_amount(shown) != self.amount:
            raise ChallanSiteError(DIFFERENT_AMOUNT + MAYBE_STARTED)

    def _gateway_page(self) -> None:
        page = self.page
        self._wait(_field("payGate"), _CONTEST_POPUP, _ANSWER_POPUP)
        self._check_page(GATEWAY_HOSTS)
        self._check_amount(page.locator(_field("pgiamount")).first.input_value())
        gateway = page.locator(_field("payGate")).first
        options = gateway.locator("option").filter(
            has_text=re.compile(r"e-?\s?challan", re.IGNORECASE)
        )
        if not self._attached(options.first) or self._attached(options.nth(1), 500):
            raise ChallanSiteError(PAGE_CHANGED + MAYBE_STARTED)
        value = options.first.get_attribute("value")
        if not value:
            raise ChallanSiteError(PAGE_CHANGED + MAYBE_STARTED)
        gateway.select_option(value=value)
        # The person accepted these terms on our screen before starting.
        page.locator(_field("checkme")).first.check()
        page.locator(_field("sendSubmit")).first.click(
            timeout=STEP_MS, no_wait_after=True
        )

    @staticmethod
    def _attached(locator, ms: int = 3_000) -> bool:
        try:
            locator.wait_for(state="attached", timeout=ms)
            return True
        except PlaywrightError:
            return False

    # ---------- echallanpg.goa.gov.in ----------

    def _goa_page(self) -> PreparedPayment:
        page = self.page
        self._wait(_field("echallanno"))
        self._check_page((GOA_PAYMENT_HOST,))
        found = page.locator(_field("echallanno")).first.input_value().strip()
        if not re.fullmatch(r"[0-9]{6,20}", found):
            raise ChallanSiteError(PAGE_CHANGED + MAYBE_STARTED)
        self._check_amount(page.locator(_field("amount")).first.input_value())
        parts = urlsplit(page.url)
        link = page.url if parts.query and len(page.url) <= MAX_URL else None
        return PreparedPayment(echallan_no=found, amount=self.amount, url=link)


def prepare_payment(
    session, challan_no: str, amount: Decimal, *, allow_file: bool = False
) -> PreparedPayment:
    return _Steps(session, challan_no, amount, allow_file).run()
