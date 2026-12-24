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
    return f'[name="{name}"], [id="{name}"]'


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

    def _wait(self, wanted, *stops) -> None:
        """Until ``wanted`` shows. ``stops``: (locator, message or None);
        None gives the text of what is showing."""
        deadline = time.monotonic() + NEXT_PAGE_SECONDS
        while time.monotonic() < deadline:
            try:
                if wanted.count() and wanted.first.is_visible():
                    return
                for locator, message in stops:
                    if locator.count() and locator.first.is_visible():
                        if message is None:
                            text = " ".join(locator.first.inner_text().split())
                            message = f'The site says: "{text[:160]}". '
                            raise ChallanSiteError(message + MAYBE_STARTED)
                        raise ChallanSiteError(message)
            except PlaywrightError:
                if self.page.is_closed():
                    raise
                # The page is changing; look again.
            self.page.wait_for_timeout(200)
        raise ChallanSiteError(self._why(TOO_SLOW) + MAYBE_STARTED)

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
        gateway = page.locator(_field("payGate"))
        self._wait(
            gateway,
            (page.locator(".modern-modal-content"), CONTESTED),
            (page.locator(".swal2-popup .swal2-title"), None),
        )
        self._check_page(GATEWAY_HOSTS)
        self._check_amount(page.locator(_field("pgiamount")).first.input_value())
        names = [
            " ".join(t.split())
            for t in gateway.first.locator("option").all_text_contents()
        ]
        match = [
            i
            for i, t in enumerate(names)
            if re.search(r"e-?\s?challan", t, re.IGNORECASE)
        ]
        if len(match) != 1:
            raise ChallanSiteError(PAGE_CHANGED + MAYBE_STARTED)
        gateway.first.select_option(index=match[0])
        # The person accepted these terms on our screen before starting.
        page.locator(_field("checkme")).first.check()
        page.locator(_field("sendSubmit")).first.click(
            timeout=STEP_MS, no_wait_after=True
        )

    # ---------- echallanpg.goa.gov.in ----------

    def _goa_page(self) -> PreparedPayment:
        page = self.page
        number = page.locator(_field("echallanno"))
        self._wait(number)
        self._check_page((GOA_PAYMENT_HOST,))
        found = number.first.input_value().strip()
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
