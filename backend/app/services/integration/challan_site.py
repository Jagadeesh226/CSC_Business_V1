"""The government e-Challan site in headless Chromium (CHALLAN_PROVIDER=echallan).

Mapped on 20 Dec 2026 with a real look-up (an Angular app, few stable ids):

1. The entry page (CHALLAN_ENTRY_URL, .../challan/challan-services) has a
   "Pay Challan" tile that leads to the look-up form (/challan).
2. Radios ``#CHLN``, ``#RC`` (vehicle number) and ``#DL``; after ``#RC`` an
   input with placeholder "Enter Vehicle Number".
3. CAPTCHA ``img.captcha-image`` (a data: PNG, case-sensitive), refresh
   ``img.refresh-captcha-img``, answer input "Enter Captcha Here", submit
   ``button.get-details-btn``.
4. The site's own API answers are encrypted, so the rendered page is read:
   ``.results-table-for-fleet`` holds one table per state; columns are
   matched by header text (CHALLAN NO, DEPARTMENT, RTO / CIRCLE, CHALLAN
   DATE, AMOUNT, STATUS). The violator name column is never read.
5. Each row's eye button (``button.view-btn``) opens a viewer with
   ``img.viewer-img`` ("Vehicle-Image (1 / 2)"), ``button.next-btn`` and
   ``button.viewer-close-btn``; a challan without pictures shows a
   SweetAlert "No record(s) found." instead.
6. Any other SweetAlert, toast or message after submitting is classified by
   ``challan.classify_message`` (wrong CAPTCHA / no records / failed).

The CAPTCHA is always typed by a person: this module only shows its picture
and types the answer it is given. It never pays anything.

Playwright's sync API is used from ONE thread (the worker's challan runner).
"""

import base64
import logging
import time

from app.services.integration.challan import (
    MAX_PICTURES_PER_CHALLAN,
    ChallanResult,
    ChallanSiteError,
    FoundChallan,
    classify_message,
    parse_amount,
    parse_date,
)

log = logging.getLogger(__name__)

PAGE_TIMEOUT_MS = 60_000  # slow connections: the site can take a while
PICTURE_TIMEOUT_MS = 30_000
MAX_PICTURE_BYTES = 5 * 1024 * 1024
NOT_REACHABLE = "The e-Challan website did not respond. Please try again later."
PAGE_CHANGED = (
    "The e-Challan website did not show what was expected (it may have "
    "changed). Please check on the website directly."
)

# Waits for the outcome of a submit; returns null until there is one.
_OUTCOME_JS = r"""
(base) => {
  const visible = (el) => !!el && el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility !== 'hidden';
  const results = document.querySelector('.results-table-for-fleet');
  if (results && /total/i.test(results.textContent || '')) {
    return {kind: 'results'};
  }
  const swal = document.querySelector('.swal2-popup');
  if (visible(swal)) {
    // Title and text only, not the button captions.
    const parts = [...swal.querySelectorAll(
      '.swal2-title, .swal2-html-container, .swal2-content')]
      .map((el) => (el.innerText || '').trim()).filter(Boolean);
    const text = parts.join(' ') || (swal.innerText || '').trim();
    if (text) return {kind: 'message', text};
  }
  const toastSel = '.toast-message, #toast-container .toast, .toast-body, ' +
    '.mat-mdc-snack-bar-container, .mat-snack-bar-container, .alert-danger, ' +
    '.alert-warning, .error-message, [role="alert"]';
  for (const el of document.querySelectorAll(toastSel)) {
    const text = (el.innerText || '').trim();
    if (visible(el) && text) return {kind: 'message', text};
  }
  const body = document.body ? document.body.innerText : '';
  const count = (re) => (body.match(re) || []).length;
  if (count(/no\s*records?\s*(were\s*)?found/gi) > base.noRecords) {
    return {kind: 'message', text: 'No Records Found'};
  }
  if (count(new RegExp(base.captchaSrc, 'gi')) > base.captcha) {
    return {kind: 'message', text: 'Invalid Captcha'};
  }
  return null;
}
"""

_BASELINE_JS = r"""
(captchaSrc) => {
  const body = document.body ? document.body.innerText : '';
  const count = (re) => (body.match(re) || []).length;
  return {
    noRecords: count(/no\s*records?\s*(were\s*)?found/gi),
    captcha: count(new RegExp(captchaSrc, 'gi')),
    captchaSrc,
  };
}
"""
_CAPTCHA_WORDS = (
    r"(invalid|wrong|incorrect)\s+captcha|captcha\s+(is\s+)?"
    r"(invalid|wrong|incorrect|mismatch)"
)

# Reads every challan row; cell text keeps <br> as a space.
_ROWS_JS = r"""
() => {
  const text = (node) => {
    let out = '';
    for (const child of node.childNodes) {
      if (child.nodeType === 3) out += child.data;
      else if (child.nodeName === 'BR') out += ' ';
      else if (child.nodeType === 1) out += ' ' + text(child) + ' ';
    }
    return out;
  };
  const clean = (s) => s.replace(/\s+/g, ' ').trim();
  const root = document.querySelector('.results-table-for-fleet') || document;
  const rows = [];
  root.querySelectorAll('table').forEach((table, ti) => {
    const box = table.closest('.state-container') ||
      table.closest('.carousel-slide') || table.parentElement;
    const m = clean(box ? box.textContent : '').match(/STATE\s*:\s*([A-Z]{2})/i);
    let heads = [...table.querySelectorAll('thead th')];
    if (!heads.length) {
      const first = table.querySelector('tr');
      heads = first ? [...first.querySelectorAll('th')] : [];
    }
    const names = heads.map((h) => clean(text(h)).toUpperCase());
    table.querySelectorAll('tr').forEach((tr, ri) => {
      const cells = [...tr.querySelectorAll('td')];
      if (!cells.length) return;
      const values = {};
      cells.forEach((td, i) => { values[names[i] || ('COL' + i)] = clean(text(td)); });
      const amount = tr.querySelector('td.amount-cell');
      if (amount) values['__AMOUNT'] = clean(text(amount));
      rows.push({
        table: ti, row: ri, state: m ? m[1].toUpperCase() : null, values,
        view: !!tr.querySelector('button.view-btn, button[title="Challan Image"]'),
      });
    });
  });
  const total = clean(root.textContent || '').match(/Total\s*:\s*(\d+)/i);
  return {rows, total: total ? parseInt(total[1], 10) : null};
}
"""

_CLICK_VIEW_JS = r"""
([ti, ri]) => {
  const root = document.querySelector('.results-table-for-fleet') || document;
  const table = root.querySelectorAll('table')[ti];
  const tr = table && table.querySelectorAll('tr')[ri];
  const b = tr && tr.querySelector('button.view-btn, button[title="Challan Image"]');
  if (!b) return false;
  b.click();
  return true;
}
"""

_VIEWER_STATE_JS = r"""
(prev) => {
  const visible = (el) => !!el && el.getClientRects().length > 0;
  const img = document.querySelector('img.viewer-img');
  if (visible(img) && img.getAttribute('src') && img.getAttribute('src') !== prev
      && img.complete) {
    let m = null;
    for (let el = img.parentElement, i = 0; el && !m && i < 6;
         el = el.parentElement, i++) {
      m = (el.innerText || '').match(/\(\s*(\d+)\s*\/\s*(\d+)\s*\)/);
    }
    return {kind: 'picture', src: img.getAttribute('src'),
            at: m ? +m[1] : 1, of: m ? +m[2] : 1};
  }
  const swal = document.querySelector('.swal2-popup');
  if (visible(swal)) return {kind: 'none'};
  return null;
}
"""


def _pick(values: dict[str, str], *needles: str, avoid: str = "") -> str | None:
    for key, value in values.items():
        if any(n in key for n in needles) and not (avoid and avoid in key):
            return value or None
    return None


def decode_data_uri(src: str | None) -> bytes | None:
    if not src or not src.startswith("data:") or "," not in src:
        return None
    head, data = src.split(",", 1)
    if ";base64" not in head:
        return None
    try:
        return base64.b64decode(data, validate=False)
    except ValueError:
        return None


def row_to_challan(row: dict) -> FoundChallan | None:
    values = {k: v for k, v in row["values"].items() if k != "__AMOUNT"}
    number = _pick(values, "CHALLAN NO", "CHALLAN NUMBER")
    if not number:
        return None
    amount_text = row["values"].get("__AMOUNT") or _pick(values, "AMOUNT")
    status = None
    for key, value in values.items():
        if key == "STATUS" or (key.endswith("STATUS") and "PAYMENT" not in key):
            status = value or None
            break
    return FoundChallan(
        challan_no=number[:60],
        challan_date=parse_date(_pick(values, "DATE")),
        state=(row.get("state") or None),
        department=(_pick(values, "DEPARTMENT") or "")[:200] or None,
        office=(_pick(values, "RTO", "CIRCLE", "OFFICE") or "")[:200] or None,
        amount=parse_amount(amount_text),
        status=(status or "")[:60] or None,
    )


class EChallanSession:
    def __init__(self, context, page) -> None:
        self._context = context
        self.page = page

    # ---------- opening ----------

    def start(self, entry_url: str, registration: str) -> None:
        page = self.page
        page.goto(entry_url, wait_until="domcontentloaded")
        rc = page.locator("#RC")
        if not rc.count():
            page.get_by_text("Pay Challan", exact=True).first.click()
            rc.wait_for(state="attached")
        self._click(rc)
        number = page.get_by_placeholder("Enter Vehicle Number")
        number.wait_for(state="visible")
        number.fill(registration)
        self._wait_new_captcha(None)

    def _click(self, locator) -> None:
        try:
            locator.click(timeout=5_000)
        except Exception:  # noqa: BLE001 - styled radios may be covered
            locator.evaluate("el => el.click()")

    # ---------- CAPTCHA ----------

    def _captcha_src(self) -> str | None:
        return self.page.locator("img.captcha-image").first.get_attribute("src")

    def _wait_new_captcha(self, previous: str | None, timeout: int | None = None):
        self.page.wait_for_function(
            """(prev) => {
                const i = document.querySelector('img.captcha-image');
                const s = i && i.getAttribute('src');
                return !!s && s !== prev && i.complete && i.naturalWidth > 0;
            }""",
            arg=previous,
            timeout=timeout or PAGE_TIMEOUT_MS,
        )

    def captcha(self) -> bytes:
        data = decode_data_uri(self._captcha_src())
        if data is None:
            data = self.page.locator("img.captcha-image").first.screenshot(type="png")
        return data

    def new_captcha(self) -> bytes:
        previous = self._captcha_src()
        self._click(self.page.locator("img.refresh-captcha-img").first)
        self._wait_new_captcha(previous)
        self.page.get_by_placeholder("Enter Captcha Here").fill("")
        return self.captcha()

    # ---------- submitting ----------

    def submit(self, answer: str) -> ChallanResult:
        page = self.page
        previous = self._captcha_src()
        base = page.evaluate(_BASELINE_JS, _CAPTCHA_WORDS)
        page.get_by_placeholder("Enter Captcha Here").fill(answer)
        page.locator("button.get-details-btn").first.click()
        handle = page.wait_for_function(_OUTCOME_JS, arg=base, timeout=PAGE_TIMEOUT_MS)
        outcome = handle.json_value()
        if outcome["kind"] == "results":
            return self._read_results()
        text = " ".join(str(outcome.get("text") or "").split())[:300]
        kind = classify_message(text)
        self._dismiss_popup()
        if kind == "wrong_captcha":
            self._fresh_captcha_after_wrong(previous)
        return ChallanResult(kind, text or None)

    def _dismiss_popup(self) -> None:
        button = self.page.locator(".swal2-popup .swal2-confirm")
        try:
            if button.count() and button.first.is_visible():
                button.first.click(timeout=5_000)
                self.page.locator(".swal2-popup").first.wait_for(
                    state="hidden", timeout=5_000
                )
        except Exception:  # noqa: BLE001 - a stuck pop-up is not fatal here
            log.info("e-Challan pop-up did not close.")

    def _fresh_captcha_after_wrong(self, previous: str | None) -> None:
        try:
            self._wait_new_captcha(previous, timeout=3_000)
        except Exception:  # noqa: BLE001 - the site did not refresh it itself
            self.new_captcha()
        self.page.get_by_placeholder("Enter Captcha Here").fill("")

    # ---------- results ----------

    def _read_results(self) -> ChallanResult:
        data = self.page.evaluate(_ROWS_JS)
        items: list[FoundChallan] = []
        for row in data["rows"]:
            challan = row_to_challan(row)
            if challan is None:
                continue
            if row["view"]:
                challan.pictures = self._pictures(row["table"], row["row"])
            items.append(challan)
        if data.get("total") is not None and data["total"] != len(items):
            log.warning(
                "e-Challan total says %s challans; %s rows read.",
                data["total"],
                len(items),
            )
        if not items:
            if data.get("total") == 0:
                return ChallanResult("no_records", "No Records Found")
            raise ChallanSiteError(PAGE_CHANGED)
        return ChallanResult("found", items=items)

    def _pictures(self, table: int, row: int) -> list[bytes]:
        page = self.page
        pictures: list[bytes] = []
        try:
            if not page.evaluate(_CLICK_VIEW_JS, [table, row]):
                return pictures
            previous = None
            while len(pictures) < MAX_PICTURES_PER_CHALLAN:
                state = page.wait_for_function(
                    _VIEWER_STATE_JS, arg=previous, timeout=PICTURE_TIMEOUT_MS
                ).json_value()
                if state["kind"] == "none":
                    self._dismiss_popup()
                    return pictures
                data = decode_data_uri(state["src"])
                if data is None:
                    data = page.locator("img.viewer-img").first.screenshot(type="png")
                if len(data) <= MAX_PICTURE_BYTES:
                    pictures.append(data)
                if state["at"] >= state["of"]:
                    break
                previous = state["src"]
                page.locator("button.next-btn").first.evaluate("el => el.click()")
            self._close_viewer()
        except Exception as exc:  # noqa: BLE001 - keep the challan, skip pictures
            log.warning("e-Challan pictures not read (%s).", type(exc).__name__)
            self._close_viewer()
        return pictures

    def _close_viewer(self) -> None:
        try:
            close = self.page.locator("button.viewer-close-btn")
            if close.count():
                close.first.evaluate("el => el.click()")
                self.page.locator("img.viewer-img").first.wait_for(
                    state="hidden", timeout=5_000
                )
        except Exception:  # noqa: BLE001 - the page is closed soon anyway
            log.debug("e-Challan clean-up step skipped.")

    def close(self) -> None:
        try:
            self._context.close()
        except Exception:  # noqa: BLE001 - browser may already be gone
            log.debug("e-Challan clean-up step skipped.")


class EChallanProvider:
    """One headless Chromium for all checks of this worker; one browser
    context (no shared cookies) per check. The browser starts on first use
    and is closed by ``shutdown`` (the runner calls it when idle)."""

    def __init__(self, entry_url: str, *, timeout_ms: int = PAGE_TIMEOUT_MS) -> None:
        self.entry_url = entry_url
        self.timeout_ms = timeout_ms
        self._playwright = None
        self._browser = None

    def _ensure_browser(self):
        if self._browser is not None and self._browser.is_connected():
            return self._browser
        from playwright.sync_api import sync_playwright

        if self._playwright is None:
            self._playwright = sync_playwright().start()
        # Small /dev/shm in containers: use /tmp instead.
        self._browser = self._playwright.chromium.launch(
            headless=True, args=["--disable-dev-shm-usage"]
        )
        return self._browser

    def open(self, registration: str) -> EChallanSession:
        started = time.monotonic()
        try:
            browser = self._ensure_browser()
        except Exception as exc:  # noqa: BLE001 - reported as a safe message
            log.error("Chromium did not start (%s).", type(exc).__name__)
            raise ChallanSiteError(
                "The browser for e-Challan checks is not installed or did not "
                "start. Ask the admin to check the background worker."
            ) from None
        context = browser.new_context(
            locale="en-IN",
            viewport={"width": 1280, "height": 900},
            accept_downloads=False,
            service_workers="block",
        )
        context.set_default_timeout(self.timeout_ms)
        session = EChallanSession(context, context.new_page())
        try:
            session.start(self.entry_url, registration)
        except Exception as exc:  # noqa: BLE001 - reported as a safe message
            session.close()
            log.warning(
                "e-Challan page did not open (%s) after %.0f s.",
                type(exc).__name__,
                time.monotonic() - started,
            )
            raise ChallanSiteError(NOT_REACHABLE) from None
        return session

    def shutdown(self) -> None:
        try:
            if self._browser is not None:
                self._browser.close()
        except Exception:  # noqa: BLE001
            log.debug("e-Challan clean-up step skipped.")
        try:
            if self._playwright is not None:
                self._playwright.stop()
        except Exception:  # noqa: BLE001
            log.debug("e-Challan clean-up step skipped.")
        self._browser = None
        self._playwright = None
