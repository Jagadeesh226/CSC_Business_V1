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
6. Under PAYMENT (mapped 24 Dec 2026) a row has ``button.status-btn-fleet``
   ("Click to Show Status": a SweetAlert with a text the page already has),
   or ``button.verify-btn-fleet`` (asks the bank about a payment that was
   started), or neither, and then the row's tick box is active because it
   can be paid online. Only the status button is ever pressed.
7. Any other SweetAlert, toast or message that appears after submitting is
   classified by ``challan.classify_message`` (wrong CAPTCHA / no records /
   failed). Messages already on the page before submitting are ignored. A
   CAPTCHA picture that changes with no other answer is a wrong CAPTCHA.

The CAPTCHA is always typed by a person: this module only shows its picture
and types the answer it is given. It never pays anything; ``prepare_payment``
(challan_pay.py) goes as far as the page where a person pays.

Robustness rules:
- Every call into the page has a time limit. In-page reads go through
  ``wait_for_function`` (which has one) and return a JSON string, so
  reading the value never needs the page again.
- The browser may only reach the allowed hosts (CHALLAN_ALLOWED_HOSTS,
  default *.parivahan.nic.in and *.parivahan.gov.in) and never a private,
  loopback or link-local address.
- Pictures have a budget per check (time, bytes, count); what was read is
  kept.

Playwright's sync API is used from ONE thread (the worker's challan runner).
"""

import base64
import functools
import ipaddress
import json
import logging
import socket
import time
from collections.abc import Callable, Iterable
from decimal import Decimal
from urllib.parse import urlsplit

from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import TimeoutError as PlaywrightTimeout

from app.services.integration import challan_pay
from app.services.integration.challan import (
    GOA_PAYMENT_HOST,
    MAX_PICTURES_PER_CHALLAN,
    ChallanResult,
    ChallanSiteError,
    FoundChallan,
    PreparedPayment,
    classify_message,
    parse_amount,
    parse_date,
)

log = logging.getLogger(__name__)

PAGE_TIMEOUT_MS = 45_000  # opening the site (slow connections)
ANSWER_TIMEOUT_MS = 45_000  # waiting for the site's answer to a submit
STEP_TIMEOUT_MS = 10_000  # one read or click in the page
PICTURE_TIMEOUT_MS = 20_000  # one picture in the viewer
PICTURE_BUDGET_SECONDS = 45.0  # all pictures of one check
PICTURE_BUDGET_BYTES = 5 * 1024 * 1024
STATUS_TIMEOUT_MS = 3_000
LATE_POPUP_MS = 2_000
PAYMENT_BUDGET_SECONDS = 8.0
MAX_PICTURES_PER_CHECK = 30
MAX_CAPTCHA_BYTES = 200_000
RESULTS_SETTLE_SECONDS = 1.0  # row count unchanged this long = fully drawn
RESULTS_MAX_WAIT_SECONDS = 15.0
QUIET_AFTER_CAPTCHA_CHANGE_MS = 2_000
DEFAULT_ALLOWED_HOSTS = ("parivahan.nic.in", "parivahan.gov.in")
DNS_CACHE_SECONDS = 300.0

PNG = b"\x89PNG\r\n\x1a\n"
JPEG = b"\xff\xd8\xff"

NOT_RESPONDED = "The e-Challan site did not respond. Try again."
CAPTCHA_DOWN = (
    "The e-Challan site is not working right now (its CAPTCHA picture did "
    "not load). Please try again later."
)
PAGE_CHANGED = (
    "The e-Challan website did not show what was expected (it may have "
    "changed). Please check on the website directly."
)

_VISIBLE = """
  const visible = (el) => !!el && el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility !== 'hidden';
"""
_MESSAGE_SEL = (
    ".swal2-popup, .toast-message, #toast-container .toast, .toast-body, "
    ".mat-mdc-snack-bar-container, .mat-snack-bar-container, .alert-danger, "
    ".alert-warning, .error-message, [role='alert']"
)
_NO_RECORDS_RE = r"no\s*records?\s*(were\s*)?found"
_CAPTCHA_WORDS = (
    r"(invalid|wrong|incorrect)\s+captcha|captcha\s+(is\s+)?"
    r"(invalid|wrong|incorrect|mismatch)"
)

# Text of a message element: a SweetAlert's title and text, not its buttons.
_MESSAGE_TEXT = """
  const messageText = (el) => {
    if (el.matches('.swal2-popup')) {
      const parts = [...el.querySelectorAll(
        '.swal2-title, .swal2-html-container, .swal2-content')]
        .map((p) => (p.innerText || '').trim()).filter(Boolean);
      if (parts.length) return parts.join(' ');
    }
    return (el.innerText || '').trim();
  };
"""

# Before submitting: mark the messages already showing, count site texts.
_BASELINE_JS = (
    "(arg) => {"
    + _VISIBLE
    + _MESSAGE_TEXT
    + """
  for (const el of document.querySelectorAll(arg.sel)) {
    if (visible(el)) el.dataset.cscSeen = messageText(el);
    else delete el.dataset.cscSeen;
  }
  const body = document.body ? document.body.innerText : '';
  const count = (src) => (body.match(new RegExp(src, 'gi')) || []).length;
  const img = document.querySelector('img.captcha-image');
  return {noRecords: count(arg.noRecords), captcha: count(arg.captchaWords),
          captchaSrc: img ? img.getAttribute('src') : null};
}"""
)

# After submitting: the outcome, or null until there is one.
_OUTCOME_JS = (
    "(base) => {"
    + _VISIBLE
    + _MESSAGE_TEXT
    + """
  const results = document.querySelector('.results-table-for-fleet');
  if (visible(results) && /total/i.test(results.textContent || '')) {
    return {kind: 'results'};
  }
  for (const el of document.querySelectorAll(base.sel)) {
    if (!visible(el)) { delete el.dataset.cscSeen; continue; }
    const text = messageText(el);
    if (!text || el.dataset.cscSeen === text) continue;  // shown before submit
    const source = el.matches('.swal2-popup') ? 'popup' : 'toast';
    return {kind: 'message', text, source};
  }
  const body = document.body ? document.body.innerText : '';
  const count = (src) => (body.match(new RegExp(src, 'gi')) || []).length;
  if (count(base.noRecordsRe) > base.noRecords) {
    return {kind: 'message', text: 'No Records Found', source: 'page-text'};
  }
  if (count(base.captchaWords) > base.captcha) {
    return {kind: 'message', text: 'Invalid Captcha', source: 'page-text'};
  }
  if (!base.ignoreCaptcha) {
    const img = document.querySelector('img.captcha-image');
    const src = img ? img.getAttribute('src') : null;
    if (src && src !== base.captchaSrc) return {kind: 'captcha_changed'};
  }
  return null;
}"""
)

_TEXT_OF = """
  const textOf = (node) => {
    let out = '';
    for (const child of node.childNodes) {
      if (child.nodeType === 3) out += child.data;
      else if (child.nodeName === 'BR') out += ' ';
      else if (child.nodeType === 1) out += ' ' + textOf(child) + ' ';
    }
    return out;
  };
  const clean = (s) => s.replace(/\\s+/g, ' ').trim();
"""

# How far the results are drawn: rows so far and the "Total : N" number.
_RESULTS_STATE_JS = (
    "(noRecords) => {"
    + _VISIBLE
    + """
  const root = document.querySelector('.results-table-for-fleet');
  let rows = 0;
  if (root) root.querySelectorAll('table tr').forEach((tr) => {
    if (tr.querySelector('td')) rows++;
  });
  const total = root ? (root.textContent || '').match(/Total\\s*:\\s*(\\d+)/i) : null;
  const body = document.body ? document.body.innerText : '';
  return {rows, total: total ? parseInt(total[1], 10) : null,
          visible: visible(root),
          saysNoRecords: new RegExp(noRecords, 'i').test(body)};
}"""
)

# The row's "Click to Show Status" button. Anything that could pay or verify
# a payment is never taken for it, whatever its class.
_STATUS_BUTTON = """
  const statusButton = (tr) => {
    const b = tr.querySelector('button.status-btn-fleet');
    if (!b || b.disabled) return null;
    const label = (b.textContent + ' ' + (b.title || '')).toLowerCase();
    return label.includes('status') && !/pay|verify|proceed/.test(label) ? b : null;
  };
"""

# Reads every challan row; cell text keeps <br> as a space.
_ROWS_JS = (
    "() => {"
    + _TEXT_OF
    + _STATUS_BUTTON
    + """
  const payment = (tr) => {
    if (statusButton(tr)) return 'status';
    if (tr.querySelector('button.verify-btn-fleet')) return 'verify';
    const tick = tr.querySelector('input.row-checkbox');
    return tick && !tick.disabled ? 'payable' : null;
  };
  const root = document.querySelector('.results-table-for-fleet') || document;
  const rows = [];
  root.querySelectorAll('table').forEach((table, ti) => {
    const box = table.closest('.state-container') ||
      table.closest('.carousel-slide') || table.parentElement;
    const m = clean(box ? box.textContent : '').match(/STATE\\s*:\\s*([A-Z]{2})/i);
    let heads = [...table.querySelectorAll('thead th')];
    if (!heads.length) {
      const first = table.querySelector('tr');
      heads = first ? [...first.querySelectorAll('th')] : [];
    }
    const names = heads.map((h) => clean(textOf(h)).toUpperCase());
    table.querySelectorAll('tr').forEach((tr, ri) => {
      const cells = [...tr.querySelectorAll('td')];
      if (!cells.length) return;
      const values = {};
      cells.forEach((td, i) => { values[names[i] || ('COL' + i)] = clean(textOf(td)); });
      const amount = tr.querySelector('td.amount-cell');
      if (amount) values['__AMOUNT'] = clean(textOf(amount));
      rows.push({
        table: ti, row: ri, state: m ? m[1].toUpperCase() : null, values,
        view: !!tr.querySelector('button.view-btn, button[title="Challan Image"]'),
        pay: payment(tr),
      });
    });
  });
  const total = clean(root.textContent || '').match(/Total\\s*:\\s*(\\d+)/i);
  return {rows, total: total ? parseInt(total[1], 10) : null};
}"""
)

_CLICK_STATUS_JS = (
    "([ti, ri, no]) => {"
    + _STATUS_BUTTON
    + """
  const root = document.querySelector('.results-table-for-fleet') || document;
  const table = root.querySelectorAll('table')[ti];
  const tr = table && table.querySelectorAll('tr')[ri];
  const b = tr && tr.textContent.includes(no) && statusButton(tr);
  if (!b) return false;
  b.click();
  return true;
}"""
)

# The text of the status pop-up, once it is showing.
_STATUS_TEXT_JS = (
    "() => {"
    + _VISIBLE
    + _TEXT_OF
    + """
  const swal = document.querySelector('.swal2-popup');
  if (!visible(swal)) return null;
  const box = swal.querySelector('.swal2-html-container, .swal2-content');
  const title = swal.querySelector('.swal2-title');
  const heading = clean(title ? textOf(title) : '');
  return clean(box ? textOf(box) : '') ||
    (/^challan status$/i.test(heading) ? null : heading) || null;
}"""
)

_CLICK_VIEW_JS = """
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

# The viewer's next picture: one whose src differs from the last one read
# (the viewer may still show the previous row's picture while loading).
_VIEWER_STATE_JS = (
    "(prev) => {"
    + _VISIBLE
    + """
  const img = document.querySelector('img.viewer-img');
  if (visible(img) && img.getAttribute('src') && img.getAttribute('src') !== prev
      && img.complete) {
    let m = null;
    for (let el = img.parentElement, i = 0; el && !m && i < 6;
         el = el.parentElement, i++) {
      m = (el.innerText || '').match(/\\(\\s*(\\d+)\\s*\\/\\s*(\\d+)\\s*\\)/);
    }
    return {kind: 'picture', src: img.getAttribute('src'),
            at: m ? +m[1] : 1, of: m ? +m[2] : 1};
  }
  const swal = document.querySelector('.swal2-popup');
  if (visible(swal)) {
    return {kind: /no\\s*record/i.test(swal.textContent) ? 'none' : 'popup'};
  }
  return null;
}"""
)

_VIEWER_CLOSED_JS = (
    "() => {"
    + _VISIBLE
    + """
  return visible(document.querySelector('img.viewer-img')) ? null : true;
}"""
)
_POPUP_GONE_JS = (
    "() => {"
    + _VISIBLE
    + """
  return visible(document.querySelector('.swal2-popup')) ? null : true;
}"""
)
_POPUP_SHOWING_JS = (
    "() => {"
    + _VISIBLE
    + """
  return visible(document.querySelector('.swal2-popup'));
}"""
)
# Closes a pop-up without agreeing to anything: OK or Close by their exact
# words, else the X. False when neither is there (then Escape is pressed).
_CLOSE_POPUP_JS = """
() => {
  const swal = document.querySelector('.swal2-popup');
  const says = (b) => /^(ok|okay|close)$/i.test((b.textContent || '').trim());
  const ok = swal && swal.querySelector('.swal2-confirm');
  const x = swal && swal.querySelector('.swal2-close');
  const shown = (b) => !!b && b.getClientRects().length > 0;
  const b = shown(ok) && says(ok) ? ok : shown(x) ? x : null;
  if (!b) return false;
  b.click();
  return true;
}
"""
_CLICK_JS = """
(sel) => {
  const el = document.querySelector(sel);
  if (!el) return false;
  el.click();
  return true;
}
"""
_EXISTS_JS = "(sel) => !!document.querySelector(sel)"
_EXISTS_OR_NULL_JS = "(sel) => document.querySelector(sel) ? true : null"
_ATTR_JS = """
([sel, name]) => {
  const el = document.querySelector(sel);
  return el ? el.getAttribute(name) : null;
}
"""
_NEW_CAPTCHA_JS = """
(prev) => {
  const i = document.querySelector('img.captcha-image');
  const s = i && i.getAttribute('src');
  return (!!s && s !== prev && i.complete && i.naturalWidth > 0) ? true : null;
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


# ---------- where the browser may go ----------


def host_allowed(host: str | None, allowed: Iterable[str]) -> bool:
    host = (host or "").lower().rstrip(".")
    return bool(host) and any(
        host == suffix or host.endswith("." + suffix) for suffix in allowed
    )


def _private(address: str) -> bool:
    try:
        ip = ipaddress.ip_address(address.split("%", 1)[0])
    except ValueError:
        return True
    return not ip.is_global


class RequestGuard:
    """Decides which requests the browser may make: only the allowed hosts
    (http/https), never private, loopback or link-local addresses, and
    file: only when the entry page itself is a file (tests)."""

    def __init__(
        self,
        allowed_hosts: Iterable[str],
        *,
        allow_file: bool = False,
        resolve: Callable[[str], list[str]] | None = None,
        site: str = "e-Challan",
    ) -> None:
        self.site = site  # named in the log
        self.allowed_hosts = tuple(h.strip().lower() for h in allowed_hosts if h)
        self.allow_file = allow_file
        self._resolve = resolve or self._dns
        self._cache: dict[str, tuple[float, bool]] = {}
        self.blocked: set[str] = set()

    @staticmethod
    def _dns(host: str) -> list[str]:
        return [info[4][0] for info in socket.getaddrinfo(host, None)]

    def _public(self, host: str) -> bool:
        cached = self._cache.get(host)
        if cached and time.monotonic() - cached[0] < DNS_CACHE_SECONDS:
            return cached[1]
        try:
            addresses = self._resolve(host)
            ok = bool(addresses) and not any(_private(a) for a in addresses)
        except OSError:
            ok = True  # unknown name: the browser cannot reach it either
        self._cache[host] = (time.monotonic(), ok)
        return ok

    def allows(self, url: str) -> bool:
        parts = urlsplit(url)
        scheme = parts.scheme.lower()
        if scheme in ("data", "blob", "about"):
            return True
        if scheme == "file":
            return self.allow_file
        if scheme not in ("http", "https"):
            return False
        host = (parts.hostname or "").lower()
        try:
            ipaddress.ip_address(host)
            return False  # bare addresses are never on the allow-list
        except ValueError:
            pass
        return host_allowed(host, self.allowed_hosts) and self._public(host)

    def handle(self, route) -> None:
        url = route.request.url
        if self.allows(url):
            route.continue_()
            return
        host = urlsplit(url).hostname or urlsplit(url).scheme
        if host not in self.blocked:
            log.info("%s browser: blocked a request to %s.", self.site, host)
        self.blocked.add(host)
        route.abort()


# ---------- one check's page ----------


def _site_errors(method):
    """Playwright failures (time-outs, a crashed page) become safe messages."""

    @functools.wraps(method)
    def wrapper(self, *args, **kwargs):
        try:
            return method(self, *args, **kwargs)
        except PlaywrightError as exc:
            log.warning(
                "e-Challan page step %s failed (%s).",
                method.__name__,
                type(exc).__name__,
            )
            raise ChallanSiteError(NOT_RESPONDED) from None

    return wrapper


class EChallanSession:
    def __init__(
        self,
        context,
        page,
        *,
        answer_timeout_ms: int = ANSWER_TIMEOUT_MS,
        picture_budget_seconds: float = PICTURE_BUDGET_SECONDS,
        picture_budget_bytes: int = PICTURE_BUDGET_BYTES,
        captcha_timeout_ms: int = PAGE_TIMEOUT_MS,
        allow_file: bool = False,
    ) -> None:
        self.allow_file = allow_file
        self._context = context
        self.page = page
        self.answer_timeout_ms = answer_timeout_ms
        self.picture_budget_seconds = picture_budget_seconds
        self.picture_budget_bytes = picture_budget_bytes
        self.captcha_timeout_ms = captcha_timeout_ms
        # Set when the site's CAPTCHA request fails (e.g. its
        # captchaGenerating call answers 500).
        self._captcha_request_failed = False
        page.on("response", self._on_response)
        page.on("requestfailed", self._on_request_failed)

    def _on_response(self, response) -> None:
        if response.status >= 500 and "captcha" in response.url.lower():
            self._captcha_request_failed = True

    def _on_request_failed(self, request) -> None:
        if "captcha" in request.url.lower():
            self._captcha_request_failed = True

    # ---------- talking to the page, always with a time limit ----------

    def _poll(self, fn: str, arg=None, timeout: int = STEP_TIMEOUT_MS):
        """Wait until ``fn(arg)`` gives a non-null value and return it. The
        value comes back as a JSON string: reading it needs no page call."""
        wrapper = (
            "([a]) => { const r = (" + fn + ")(a); "
            "return (r === null || r === undefined) ? null : JSON.stringify(r); }"
        )
        handle = self.page.wait_for_function(
            wrapper, arg=[arg], timeout=timeout, polling=100
        )
        return json.loads(handle.json_value())

    def _eval(self, fn: str, arg=None, timeout: int = STEP_TIMEOUT_MS):
        return self._poll("(a) => ({v: (" + fn + ")(a)})", arg, timeout)["v"]

    def _click(self, selector: str) -> bool:
        return bool(self._eval(_CLICK_JS, selector))

    # ---------- opening ----------

    def start(self, entry_url: str, registration: str, timeout_ms: int) -> None:
        page = self.page
        try:
            page.goto(entry_url, wait_until="domcontentloaded", timeout=timeout_ms)
        except PlaywrightError:
            raise ChallanSiteError(NOT_RESPONDED) from None
        try:
            if not self._eval(_EXISTS_JS, "#RC"):
                page.get_by_text("Pay Challan", exact=True).first.click(
                    timeout=timeout_ms
                )
                self._poll(_EXISTS_OR_NULL_JS, "#RC", timeout=timeout_ms)
            try:
                page.locator("#RC").click(timeout=5_000)
            except PlaywrightError:
                self._click("#RC")  # styled radios may be covered
            number = page.get_by_placeholder("Enter Vehicle Number")
            number.wait_for(state="visible", timeout=STEP_TIMEOUT_MS)
            number.fill(registration, timeout=STEP_TIMEOUT_MS)
        except PlaywrightError as exc:
            # The site answered but its page is not as mapped (or very slow).
            log.warning("e-Challan form not found (%s).", type(exc).__name__)
            raise ChallanSiteError(PAGE_CHANGED) from None
        # The form is there; a CAPTCHA that never comes means the site
        # itself is not working (seen 20 Dec 2026: captchaGenerating 500).
        self._captcha_or_down(None, timeout_ms)

    # ---------- CAPTCHA ----------

    def _captcha_or_down(self, previous: str | None, timeout_ms: int) -> None:
        """Wait for a new CAPTCHA picture. If it does not come (or the
        site's CAPTCHA request failed), the site is not working."""
        deadline = time.monotonic() + timeout_ms / 1000
        failed_seen = False
        while True:
            remaining = int((deadline - time.monotonic()) * 1000)
            try:
                self._wait_new_captcha(previous, timeout=max(1, min(2_000, remaining)))
                return
            except PlaywrightTimeout:
                pass
            if self._captcha_request_failed:
                if failed_seen:  # one more moment after the failure, then stop
                    break
                failed_seen = True
            elif time.monotonic() >= deadline:
                break
        log.warning(
            "e-Challan CAPTCHA picture did not load (request failed: %s).",
            self._captcha_request_failed,
        )
        raise ChallanSiteError(CAPTCHA_DOWN)

    def _refresh_captcha(self, previous: str | None) -> None:
        self._captcha_request_failed = False
        self._click("img.refresh-captcha-img")
        self._captcha_or_down(previous, self.captcha_timeout_ms)

    def _captcha_src(self) -> str | None:
        return self._eval(_ATTR_JS, ["img.captcha-image", "src"])

    def _wait_new_captcha(self, previous: str | None, timeout: int | None = None):
        self._poll(_NEW_CAPTCHA_JS, previous, timeout or STEP_TIMEOUT_MS)

    def _clear_answer(self) -> None:
        self.page.get_by_placeholder("Enter Captcha Here").fill(
            "", timeout=STEP_TIMEOUT_MS
        )

    @_site_errors
    def captcha(self) -> bytes:
        data = decode_data_uri(self._captcha_src())
        if data is None or not data.startswith(PNG) or len(data) > MAX_CAPTCHA_BYTES:
            data = self.page.locator("img.captcha-image").first.screenshot(
                type="png", timeout=STEP_TIMEOUT_MS
            )
        if len(data) > MAX_CAPTCHA_BYTES:
            raise ChallanSiteError(PAGE_CHANGED)
        return data

    @_site_errors
    def new_captcha(self) -> bytes:
        previous = self._captcha_src()
        self._refresh_captcha(previous)
        self._clear_answer()
        return self.captcha()

    # ---------- submitting ----------

    @_site_errors
    def submit(
        self, answer: str, between: Callable[[], None] | None = None
    ) -> ChallanResult:
        page = self.page
        self._ensure_no_popup()
        base = self._eval(
            _BASELINE_JS,
            {
                "sel": _MESSAGE_SEL,
                "noRecords": _NO_RECORDS_RE,
                "captchaWords": _CAPTCHA_WORDS,
            },
        )
        base.update(
            sel=_MESSAGE_SEL, noRecordsRe=_NO_RECORDS_RE, captchaWords=_CAPTCHA_WORDS
        )
        previous = base["captchaSrc"]
        page.get_by_placeholder("Enter Captcha Here").fill(
            answer, timeout=STEP_TIMEOUT_MS
        )
        page.locator("button.get-details-btn").first.click(timeout=STEP_TIMEOUT_MS)
        outcome = self._poll(_OUTCOME_JS, base, timeout=self.answer_timeout_ms)
        if outcome["kind"] == "captcha_changed":
            # A new CAPTCHA and nothing else yet: give the site a moment to
            # show results or a message; if it stays quiet, it was wrong.
            try:
                outcome = self._poll(
                    _OUTCOME_JS,
                    {**base, "ignoreCaptcha": True},
                    timeout=QUIET_AFTER_CAPTCHA_CHANGE_MS,
                )
            except PlaywrightTimeout:
                self._clear_answer()
                return ChallanResult("wrong_captcha", None)
        if outcome["kind"] == "results":
            return self._read_results(between)
        text = " ".join(str(outcome.get("text") or "").split())[:300]
        kind = classify_message(text)
        if kind == "failed":
            log.info("e-Challan unclassified message (from %s).", outcome.get("source"))
        self._dismiss_popup()
        if kind == "wrong_captcha":
            self._fresh_captcha_after_wrong(previous)
        return ChallanResult(kind, text or None)

    def _ensure_no_popup(self) -> None:
        if self._eval(_POPUP_SHOWING_JS):
            self._dismiss_popup()
            if self._eval(_POPUP_SHOWING_JS):
                raise ChallanSiteError(PAGE_CHANGED)

    def _dismiss_popup(self) -> None:
        try:
            if self._eval(_POPUP_SHOWING_JS):
                if not self._eval(_CLOSE_POPUP_JS):
                    self.page.keyboard.press("Escape")
                self._poll(_POPUP_GONE_JS, timeout=2_000)
        except PlaywrightError:
            log.info("e-Challan pop-up did not close.")

    def _fresh_captcha_after_wrong(self, previous: str | None) -> None:
        try:
            self._wait_new_captcha(previous, timeout=3_000)
        except PlaywrightTimeout:
            # The site did not refresh it itself.
            self._refresh_captcha(previous)
        self._clear_answer()

    # ---------- results ----------

    def _wait_results_drawn(self) -> int:
        """Rows once the table is fully drawn: the row count matches the
        "Total : N" line, or has not changed for a second."""
        deadline = time.monotonic() + RESULTS_MAX_WAIT_SECONDS
        last, since = -1, time.monotonic()
        while True:
            state = self._eval(_RESULTS_STATE_JS, _NO_RECORDS_RE)
            rows, total = state["rows"], state["total"]
            now = time.monotonic()
            if rows != last:
                last, since = rows, now
            if rows and total is not None and rows >= total:
                return rows
            if now - since >= RESULTS_SETTLE_SECONDS and (rows or total == 0):
                if rows == 0 and not state["saysNoRecords"]:
                    raise ChallanSiteError(PAGE_CHANGED)
                return rows
            if now >= deadline:
                if rows:
                    return rows
                raise ChallanSiteError(NOT_RESPONDED)
            time.sleep(0.25)

    def _read_results(self, between: Callable[[], None] | None) -> ChallanResult:
        if self._wait_results_drawn() == 0:
            return ChallanResult("no_records", "No Records Found")
        data = self._eval(_ROWS_JS)
        rows: list[tuple[FoundChallan, dict]] = []
        for row in data["rows"]:
            challan = row_to_challan(row)
            if challan is not None:
                rows.append((challan, row))
        if data.get("total") is not None and data["total"] != len(rows):
            log.warning(
                "e-Challan total says %s challans; %s rows read.",
                data["total"],
                len(rows),
            )
        if not rows:
            raise ChallanSiteError(PAGE_CHANGED)
        self._read_payments(rows)
        self._read_pictures(rows, between)
        return ChallanResult("found", items=[challan for challan, _ in rows])

    def _read_payments(self, rows) -> None:
        """What the site shows under Payment. The page already has these
        texts, so it takes a moment per row; a row that shows nothing is left
        without a text and never spoils the check."""
        deadline = time.monotonic() + PAYMENT_BUDGET_SECONDS
        for challan, row in rows:
            challan.payment_kind = row["pay"]
            if row["pay"] != "status" or time.monotonic() >= deadline:
                continue
            try:
                if self._eval(_POPUP_SHOWING_JS):
                    # The last row's message would be taken for this one's.
                    self._dismiss_popup()
                    self._poll(_POPUP_GONE_JS, timeout=2_000)
                where = [row["table"], row["row"], challan.challan_no]
                if self._eval(_CLICK_STATUS_JS, where):
                    text = self._poll(_STATUS_TEXT_JS, timeout=STATUS_TIMEOUT_MS)
                    challan.payment_text = (
                        text if len(text) <= 500 else text[:499] + "\u2026"
                    )
            except PlaywrightError as exc:
                # Its message may still come: read no other row, or that one
                # would get this row's text.
                log.info("e-Challan status not read (%s).", type(exc).__name__)
                deadline = 0.0
                self._close_late_popup()
            self._dismiss_popup()
        self._close_other_pages()

    def _close_late_popup(self) -> None:
        try:
            self._poll(
                "() => (" + _POPUP_SHOWING_JS + ")() || null", timeout=LATE_POPUP_MS
            )
        except PlaywrightError:
            return  # none came; _pictures closes one that comes even later
        self._dismiss_popup()

    def _close_other_pages(self) -> None:
        """A status can open the court's page in a new tab: not needed."""
        for page in self._context.pages:
            if page != self.page:
                try:
                    page.close()
                except PlaywrightError:
                    log.info("e-Challan extra page did not close.")

    def _read_pictures(self, rows, between: Callable[[], None] | None) -> None:
        """Pictures within the check's budget; whatever was read is kept."""
        spent = 0.0
        bytes_left = self.picture_budget_bytes
        count_left = MAX_PICTURES_PER_CHECK
        last_src: str | None = None
        for challan, row in rows:
            if not row["view"]:
                continue
            if between is not None:
                between()  # serve other checks between rows
            if (
                spent >= self.picture_budget_seconds
                or bytes_left <= 0
                or not count_left
            ):
                log.info("e-Challan picture budget used up; the rest are skipped.")
                return
            started = time.monotonic()
            try:
                pictures, last_src = self._pictures(
                    row,
                    last_src,
                    time_left=self.picture_budget_seconds - spent,
                    bytes_left=bytes_left,
                    count_left=count_left,
                )
            except PlaywrightError as exc:
                log.warning("e-Challan pictures not read (%s).", type(exc).__name__)
                pictures = []
                self._close_viewer()
            spent += time.monotonic() - started
            challan.pictures = pictures
            bytes_left -= sum(len(p) for p in pictures)
            count_left -= len(pictures)

    def _pictures(
        self,
        row: dict,
        last_src: str | None,
        *,
        time_left: float,
        bytes_left: int,
        count_left: int,
    ) -> tuple[list[bytes], str | None]:
        pictures: list[bytes] = []
        deadline = time.monotonic() + time_left
        # The previous row's viewer must be closed, or its picture could be
        # taken for this row's.
        if not self._viewer_closed():
            return pictures, last_src
        self._dismiss_popup()
        if not self._eval(_CLICK_VIEW_JS, [row["table"], row["row"]]):
            return pictures, last_src
        previous = last_src
        popups = 0
        while len(pictures) < min(MAX_PICTURES_PER_CHALLAN, count_left):
            remaining_ms = int((deadline - time.monotonic()) * 1000)
            if remaining_ms <= 0:
                break
            try:
                state = self._poll(
                    _VIEWER_STATE_JS,
                    previous,
                    timeout=min(PICTURE_TIMEOUT_MS, remaining_ms),
                )
            except PlaywrightTimeout:
                if not pictures:
                    raise
                break  # keep the pictures of this row read so far
            if state["kind"] == "popup" and popups < 2:
                popups += 1  # a late status message, not about pictures
                self._dismiss_popup()
                continue
            if state["kind"] in ("none", "popup"):
                self._dismiss_popup()
                return pictures, previous
            previous = state["src"]
            data = decode_data_uri(state["src"])
            if data is None:
                data = self.page.locator("img.viewer-img").first.screenshot(
                    type="png", timeout=STEP_TIMEOUT_MS
                )
            if not data.startswith((JPEG, PNG)):
                break
            if len(data) > bytes_left:
                break
            pictures.append(data)
            bytes_left -= len(data)
            if state["at"] >= state["of"]:
                break
            self._click("button.next-btn")
        self._close_viewer()
        return pictures, previous

    def _viewer_closed(self) -> bool:
        try:
            self._poll(_VIEWER_CLOSED_JS, timeout=500)
            return True
        except PlaywrightTimeout:
            self._close_viewer()
        try:
            self._poll(_VIEWER_CLOSED_JS, timeout=3_000)
            return True
        except PlaywrightTimeout:
            log.warning("e-Challan picture viewer stayed open; pictures skipped.")
            return False

    def _close_viewer(self) -> None:
        try:
            if self._click("button.viewer-close-btn"):
                self._poll(_VIEWER_CLOSED_JS, timeout=5_000)
        except PlaywrightError:
            log.info("e-Challan picture viewer did not close.")

    # ---------- paying ----------

    def ready_for_payment(self) -> None:
        """Nothing may cover the results or be mistaken for an answer."""
        if not self._viewer_closed():
            raise ChallanSiteError(PAGE_CHANGED)
        self._ensure_no_popup()

    @_site_errors
    def prepare_payment(self, challan_no: str, amount: Decimal) -> PreparedPayment:
        return challan_pay.prepare_payment(
            self, challan_no, amount, allow_file=self.allow_file
        )

    def close(self) -> None:
        try:
            self._context.close()
        except Exception:  # noqa: BLE001 - browser may already be gone
            log.debug("e-Challan page already closed.")


class EChallanProvider:
    """One headless Chromium for all checks of this worker; one browser
    context (no shared cookies) per check. The browser starts on first use,
    is started again if it died, and is closed by ``shutdown`` (the runner
    calls it when idle)."""

    def __init__(
        self,
        entry_url: str,
        *,
        timeout_ms: int = PAGE_TIMEOUT_MS,
        allowed_hosts: Iterable[str] = DEFAULT_ALLOWED_HOSTS,
        answer_timeout_ms: int = ANSWER_TIMEOUT_MS,
        picture_budget_seconds: float = PICTURE_BUDGET_SECONDS,
        picture_budget_bytes: int = PICTURE_BUDGET_BYTES,
    ) -> None:
        self.entry_url = entry_url
        self.timeout_ms = timeout_ms
        self.answer_timeout_ms = answer_timeout_ms
        self.picture_budget_seconds = picture_budget_seconds
        self.picture_budget_bytes = picture_budget_bytes
        self.guard = RequestGuard(
            (*allowed_hosts, GOA_PAYMENT_HOST),
            allow_file=urlsplit(entry_url).scheme == "file",
        )
        self._playwright = None
        self._browser = None

    def _ensure_browser(self):
        if self._browser is not None and self._browser.is_connected():
            return self._browser
        if self._browser is not None or self._playwright is not None:
            self.shutdown()  # it died: start afresh
        from playwright.sync_api import sync_playwright

        try:
            self._playwright = sync_playwright().start()
            # Small /dev/shm in containers: use /tmp instead.
            self._browser = self._playwright.chromium.launch(
                headless=True, args=["--disable-dev-shm-usage"]
            )
        except Exception:
            self.shutdown()
            raise
        return self._browser

    def open(self, registration: str) -> EChallanSession:
        started = time.monotonic()
        try:
            browser = self._ensure_browser()
            context = browser.new_context(
                locale="en-IN",
                viewport={"width": 1280, "height": 900},
                accept_downloads=False,
                service_workers="block",
            )
        except Exception as exc:  # noqa: BLE001 - reported as a safe message
            log.error("Chromium did not start (%s).", type(exc).__name__)
            self.shutdown()
            raise ChallanSiteError(
                "The browser for e-Challan checks is not installed or did not "
                "start. Ask the admin to check the background worker."
            ) from None
        session = None
        try:
            context.set_default_timeout(STEP_TIMEOUT_MS)
            context.route("**/*", self.guard.handle)
            session = EChallanSession(
                context,
                context.new_page(),
                answer_timeout_ms=self.answer_timeout_ms,
                picture_budget_seconds=self.picture_budget_seconds,
                picture_budget_bytes=self.picture_budget_bytes,
                captcha_timeout_ms=self.timeout_ms,
                allow_file=self.guard.allow_file,
            )
            session.start(self.entry_url, registration, self.timeout_ms)
        except ChallanSiteError:
            self._close_quietly(session, context)
            log.warning(
                "e-Challan page did not open after %.0f s.", time.monotonic() - started
            )
            raise
        except PlaywrightError as exc:
            self._close_quietly(session, context)
            log.warning("e-Challan page did not open (%s).", type(exc).__name__)
            raise ChallanSiteError(NOT_RESPONDED) from None
        return session

    @staticmethod
    def _close_quietly(session, context) -> None:
        if session is not None:
            session.close()
            return
        try:
            context.close()
        except Exception:  # noqa: BLE001
            log.debug("e-Challan context already closed.")

    def shutdown(self) -> None:
        try:
            if self._browser is not None:
                self._browser.close()
        except Exception:  # noqa: BLE001
            log.debug("e-Challan browser already closed.")
        try:
            if self._playwright is not None:
                self._playwright.stop()
        except Exception:  # noqa: BLE001
            log.debug("e-Challan driver already stopped.")
        self._browser = None
        self._playwright = None
