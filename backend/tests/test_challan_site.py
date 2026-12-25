"""The real e-Challan provider (Playwright) against local fixture pages.

tests/fixtures/echallan/*.html imitate the structure of the government site
(fake data). They are opened from file://: no test touches the internet.
Skipped only when Chromium for Playwright is not installed on this machine
(``uv run playwright install --only-shell chromium``).
"""

import time
from datetime import datetime
from decimal import Decimal
from pathlib import Path

import pytest

from app.services.integration import challan_pay
from app.services.integration.challan import (
    GOA_PAYMENT_HOST,
    INDIA,
    ChallanSiteError,
    classify_message,
    parse_amount,
    parse_date,
)
from app.services.integration.challan_site import (
    CAPTCHA_DOWN,
    EChallanProvider,
    RequestGuard,
    decode_data_uri,
)

FIXTURES = Path(__file__).parent / "fixtures" / "echallan"
ENTRY = (FIXTURES / "services.html").as_uri()
PNG = b"\x89PNG\r\n\x1a\n"
JPEG = b"\xff\xd8\xff"


@pytest.fixture(scope="module")
def provider():
    site = EChallanProvider(ENTRY, timeout_ms=15_000)
    try:
        site._ensure_browser()
    except Exception as exc:  # noqa: BLE001 - only a missing browser skips
        site.shutdown()
        pytest.skip(f"Chromium for Playwright is not installed ({type(exc).__name__})")
    yield site
    site.shutdown()


def _expected_picture(page, label):
    """The fixture draws each row's pictures from its challan number."""
    src = page.page.evaluate("(l) => picture(l, 'image/jpeg')", label)
    return decode_data_uri(src)


def _sharing_browser(provider, **options):
    site = EChallanProvider(ENTRY, timeout_ms=15_000, **options)
    site._playwright, site._browser = provider._playwright, provider._browser
    return site


def test_found_after_wrong_captchas_with_pictures(provider):
    page = provider.open("GA07AB1234")
    try:
        first = page.captcha()
        assert first.startswith(PNG)
        wrong = page.submit("WRONG")  # pop-up
        assert wrong.outcome == "wrong_captcha"
        second = page.captcha()
        assert second.startswith(PNG) and second != first
        third = page.new_captcha()
        assert third != second
        # A toast that stays on screen for 10 s...
        assert page.submit("TWRONG").outcome == "wrong_captcha"
        # ...is not taken as the answer to the next submits; a CAPTCHA that
        # is just redrawn with no message is a wrong answer too.
        assert page.submit("QUIET").outcome == "wrong_captcha"
        # The fixture's CAPTCHAs: AB12C, XY34Z, QW56E, RT78Y, ZZ11A, ...
        calls = []
        result = page.submit("ZZ11A", between=lambda: calls.append(1))
        assert result.outcome == "found", result
        # Rows are drawn one by one: all three are read.
        assert [i.challan_no for i in result.items] == [
            "GA1234567890123456789",
            "GA1234567890123456790",
            "MH9876543210987654321",
        ]
        assert len(calls) == 3  # other checks are served between rows
        first_item = result.items[0]
        assert first_item.state == "GA"
        assert first_item.department == "Traffic Police"
        assert first_item.office == "Test Traffic Cell"
        assert first_item.amount == Decimal("2000.00")
        assert first_item.status == "Pending"
        assert first_item.challan_date == datetime(2026, 11, 2, 10, 15, tzinfo=INDIA)
        assert [i.amount for i in result.items] == [
            Decimal("2000.00"),
            Decimal("500.00"),
            Decimal("1500.00"),
        ]
        assert result.items[2].state == "MH"  # on a hidden carousel slide
        # Each picture belongs to its own row, although the viewer keeps
        # showing the previous picture while the next one loads.
        assert result.items[0].pictures == [
            _expected_picture(page, "GA1234567890123456789 #1"),
            _expected_picture(page, "GA1234567890123456789 #2"),
        ]
        assert result.items[1].pictures == []
        assert result.items[2].pictures == [
            _expected_picture(page, "MH9876543210987654321 #1")
        ]
        assert all(p.startswith(JPEG) for i in result.items for p in i.pictures)
        # What the site shows under Payment, each row its own message.
        assert [(i.payment_kind, i.payment_text) for i in result.items] == [
            (
                "status",
                "The challan has been sent to court TEST COURT on 2026-11-10",
            ),
            ("status", "Kindly contact Test RTO"),
            ("payable", None),
        ]
        # Read only: nothing that pays was ever pressed.
        assert page.page.evaluate("window.paid") is False
    finally:
        page.close()
    # The page's request to a local address was blocked.
    assert "127.0.0.1" in provider.guard.blocked


def test_verify_and_pay_buttons_are_never_pressed(provider):
    site = _form_page(provider, "pay-kinds", timeout_ms=15_000)
    page = site.open("GA07AB1234")
    try:
        result = page.submit("AB12C")
        # The last one has the status button's class but says "Pay Now".
        assert [i.payment_kind for i in result.items] == ["status", "verify", None]
        assert [i.payment_text is None for i in result.items] == [False, True, True]
        assert len(result.items[0].pictures) == 2  # pictures are still read
        assert page.page.evaluate("window.paid") is False
    finally:
        page.close()


def test_a_status_that_shows_nothing_does_not_spoil_the_check(provider, monkeypatch):
    from app.services.integration import challan_site

    monkeypatch.setattr(challan_site, "STATUS_TIMEOUT_MS", 300)
    page = provider.open("GA07AB1234")
    try:
        page.page.evaluate("showStatus = () => {}")
        result = page.submit("AB12C")
        assert [(i.payment_kind, i.payment_text) for i in result.items] == [
            ("status", None),
            ("status", None),
            ("payable", None),
        ]
        assert [len(i.pictures) for i in result.items] == [2, 0, 1]
    finally:
        page.close()


@pytest.fixture
def pay_page(provider):
    page = provider.open("GA07AB1234")
    yield page
    page.close()


def _button(page, text):
    page.page.evaluate(
        "(t) => { const b = document.querySelector('.swal2-confirm');"
        " b.textContent = t; const old = b.onclick;"
        " b.onclick = () => { if (t !== 'OK') window.paid = true; old(); };"
        " document.addEventListener('keydown', (e) => { if (e.key === 'Escape')"
        " document.querySelector('.swal2-popup').classList.remove('show'); }); }",
        text,
    )


def test_a_pay_button_in_the_message_is_never_pressed(pay_page):
    """Review B-1: the message is closed with Escape instead."""
    _button(pay_page, "Proceed to Pay")
    result = pay_page.submit("AB12C")
    assert [i.payment_text is None for i in result.items] == [False, False, True]
    assert [len(i.pictures) for i in result.items] == [2, 0, 1]
    assert pay_page.page.evaluate("window.paid") is False


def test_a_message_without_a_button_is_closed(pay_page):
    """Review S-1."""
    _button(pay_page, "OK")
    pay_page.page.evaluate(
        "document.querySelector('.swal2-confirm').style.display = 'none'"
    )
    result = pay_page.submit("AB12C")
    assert [len(i.pictures) for i in result.items] == [2, 0, 1]


@pytest.mark.parametrize("late_ms", [600, 3_000])
def test_a_late_message_is_not_given_to_another_challan(pay_page, monkeypatch, late_ms):
    """Review B-2: it comes after the wait, or even while pictures are read."""
    from app.services.integration import challan_site

    monkeypatch.setattr(challan_site, "STATUS_TIMEOUT_MS", 300)
    pay_page.page.evaluate(
        "(ms) => { let n = 0; showStatus = (b) => setTimeout("
        "() => swal('Challan Status', b.dataset.text), n++ ? 20 : ms); }",
        late_ms,
    )
    result = pay_page.submit("AB12C")
    assert [i.payment_text for i in result.items] == [None, None, None]
    assert [len(i.pictures) for i in result.items] == [2, 0, 1]


def test_the_status_button_must_belong_to_the_challan(pay_page):
    """Review S-2: the row is checked by its number, not only its place."""
    from app.services.integration.challan_site import _CLICK_STATUS_JS

    pay_page.submit("AB12C")
    click = pay_page._eval
    assert click(_CLICK_STATUS_JS, [0, 1, "GA0000"]) is False
    assert click(_CLICK_STATUS_JS, [0, 1, "GA1234567890123456789"]) is True


def test_a_message_only_in_the_title_and_a_long_one(pay_page):
    """Review N-2 and N-3."""
    pay_page.page.evaluate(
        "() => { let n = 0; showStatus = (b) => n++ ? swal('Challan Status',"
        " 'x'.repeat(600)) : swal('Contact Test RTO'); }"
    )
    first, second, _ = pay_page.submit("AB12C").items
    assert first.payment_text == "Contact Test RTO"
    assert len(second.payment_text) == 500 and second.payment_text.endswith("\u2026")


def test_picture_budget_keeps_the_challans(provider):
    site = _sharing_browser(provider, picture_budget_bytes=1)
    page = site.open("GA07AB1234")
    try:
        result = page.submit("AB12C")
        assert result.outcome == "found"
        assert len(result.items) == 3
        assert [i.pictures for i in result.items] == [[], [], []]
    finally:
        page.close()


def test_site_that_never_answers(provider):
    site = _sharing_browser(provider, answer_timeout_ms=2_000)
    page = site.open("GA07AB1238")
    try:
        with pytest.raises(ChallanSiteError, match="did not respond. Try again"):
            page.submit("AB12C")
    finally:
        page.close()


def test_no_records(provider):
    page = provider.open("GA07AB1230")
    try:
        result = page.submit("AB12C")
        assert result.outcome == "no_records"
        assert result.items == []
    finally:
        page.close()


def test_site_error_message_is_kept(provider):
    page = provider.open("GA07AB1239")
    try:
        result = page.submit("AB12C")
        assert result.outcome == "failed"
        assert result.message == "Service temporarily unavailable"
    finally:
        page.close()


def test_unreachable_site_is_a_safe_error(provider):
    missing = EChallanProvider((FIXTURES / "missing.html").as_uri(), timeout_ms=5_000)
    missing._playwright, missing._browser = provider._playwright, provider._browser
    with pytest.raises(ChallanSiteError, match="did not respond"):
        missing.open("GA07AB1234")


def test_a_page_without_the_form_is_reported_as_changed(provider):
    other = EChallanProvider((FIXTURES / "services.html").as_uri(), timeout_ms=3_000)
    other._playwright, other._browser = provider._playwright, provider._browser
    other.entry_url = (FIXTURES / "blank.html").as_uri()
    with pytest.raises(ChallanSiteError, match="did not show what was expected"):
        other.open("GA07AB1234")


# ---------- the site's CAPTCHA not working ----------


def _form_page(provider, mode, timeout_ms=3_000):
    site = EChallanProvider(
        (FIXTURES / "challan.html").as_uri() + "#" + mode, timeout_ms=timeout_ms
    )
    site._playwright, site._browser = provider._playwright, provider._browser
    return site


def test_form_without_a_captcha_picture(provider):
    site = _form_page(provider, "captcha-down")
    with pytest.raises(ChallanSiteError) as error:
        site.open("GA07AB1234")
    assert str(error.value) == CAPTCHA_DOWN
    assert CAPTCHA_DOWN == (
        "The e-Challan site is not working right now (its CAPTCHA picture did "
        "not load). Please try again later."
    )


def test_new_captcha_that_never_loads(provider):
    site = _form_page(provider, "captcha-stops")
    page = site.open("GA07AB1234")
    try:
        assert page.captcha().startswith(PNG)
        with pytest.raises(ChallanSiteError) as error:
            page.new_captcha()
        assert str(error.value) == CAPTCHA_DOWN
    finally:
        page.close()


def test_wrong_answer_then_no_new_captcha(provider):
    site = _form_page(provider, "captcha-stops")
    page = site.open("GA07AB1234")
    try:
        # A wrong answer: the site shows a message, but no new CAPTCHA comes.
        with pytest.raises(ChallanSiteError) as error:
            page.submit("TWRONG")
        assert str(error.value) == CAPTCHA_DOWN
    finally:
        page.close()


def test_failed_captcha_request_ends_the_wait_early(provider):
    site = _form_page(provider, "captcha-stops", timeout_ms=60_000)
    page = site.open("GA07AB1234")
    try:

        class Response:
            status = 500
            url = "https://echallan.parivahan.nic.in/euser/init/captchaGenerating"

        page._click("img.refresh-captcha-img")
        page._on_response(Response())
        started = time.monotonic()
        with pytest.raises(ChallanSiteError, match="CAPTCHA picture did not load"):
            page._captcha_or_down(page._captcha_src(), 60_000)
        assert time.monotonic() - started < 10  # not the full minute
    finally:
        page.close()


def test_only_captcha_requests_count(provider):
    page = provider.open("GA07AB1234")
    try:

        class Thing:
            def __init__(self, url, status=200):
                self.url, self.status = url, status

        page._on_response(Thing("https://echallan.parivahan.nic.in/api/x", 500))
        page._on_response(Thing("https://echallan.parivahan.nic.in/captcha", 200))
        assert page._captcha_request_failed is False
        page._on_request_failed(Thing("https://echallan.parivahan.nic.in/captchaGen"))
        assert page._captcha_request_failed is True
    finally:
        page.close()


# ---------- where the browser may go ----------


def _guard(addresses=("164.100.1.1",)):
    return RequestGuard(
        ["parivahan.nic.in", "parivahan.gov.in"], resolve=lambda host: list(addresses)
    )


@pytest.mark.parametrize(
    "url, allowed",
    [
        ("https://echallan.parivahan.nic.in/challan/challan-services", True),
        ("https://parivahan.gov.in/x.js", True),
        ("data:image/png;base64,AAAA", True),
        ("http://api:8000/api/v1/health", False),
        ("http://redis:6379/", False),
        ("https://parivahan.nic.in.example.com/", False),
        ("https://evilparivahan.nic.in/", False),
        ("http://127.0.0.1:9/pixel.gif", False),
        ("http://10.0.0.5/", False),
        ("http://[::1]/", False),
        ("file:///etc/passwd", False),
        ("ftp://parivahan.nic.in/", False),
    ],
)
def test_request_guard(url, allowed):
    assert _guard().allows(url) is allowed


@pytest.mark.parametrize("address", ["127.0.0.1", "10.1.2.3", "169.254.169.254", "::1"])
def test_request_guard_refuses_allowed_names_on_private_addresses(address):
    assert _guard([address]).allows("https://echallan.parivahan.nic.in/") is False


def test_entry_url_is_checked_in_production(monkeypatch):
    from pydantic import ValidationError

    from app.core.config import Settings

    good = "https://echallan.parivahan.nic.in/challan/challan-services"
    assert Settings(app_env="production", challan_entry_url=good)
    for bad in (
        "http://echallan.parivahan.nic.in/challan",
        "https://example.com/challan",
        "file:///tmp/challan.html",
    ):
        with pytest.raises(ValidationError, match="CHALLAN_ENTRY_URL"):
            Settings(app_env="production", challan_entry_url=bad)
    with pytest.raises(ValidationError, match="CHALLAN_ENTRY_URL"):
        Settings(app_env="development", challan_entry_url="javascript:alert(1)")


# ---------- text helpers (no browser) ----------


@pytest.mark.parametrize(
    "text, outcome",
    [
        ("Invalid Captcha", "wrong_captcha"),
        ("Please enter valid captcha", "wrong_captcha"),
        ("No record(s) found.", "no_records"),
        ("No Records Found", "no_records"),
        ("Invalid Vehicle Number", "failed"),
        ("Something went wrong", "failed"),
    ],
)
def test_classify_message(text, outcome):
    assert classify_message(text) == outcome


def test_parsers():
    assert parse_amount("₹2,000") == Decimal("2000.00")
    assert parse_amount("Rs. 1,250.50") == Decimal("1250.50")
    assert parse_amount("") is None
    assert parse_date("2026-11-02 10:15:00") == datetime(
        2026, 11, 2, 10, 15, tzinfo=INDIA
    )
    assert parse_date("02-11-2026") == datetime(2026, 11, 2, tzinfo=INDIA)
    assert parse_date("soon") is None
    assert decode_data_uri("data:image/png;base64,iVBORw0KGgo=") == PNG
    assert decode_data_uri("https://example.invalid/x.png") is None


# ---------- going to the payment page ----------


def _found_page(provider, mode):
    page = _form_page(provider, mode, timeout_ms=15_000).open("GA07AB1234")
    result = page.submit("AB12C")
    assert result.outcome == "found"
    return page, result


ONLINE = "GA1234567890123456790"


@pytest.mark.parametrize("mode", ["pay-ok", "pay-please-wait"])
def test_goes_up_to_the_goa_page_and_stops(provider, mode):
    page, result = _found_page(provider, mode)
    try:
        assert result.items[1].payment_kind == "payable"
        ready = page.prepare_payment(ONLINE, Decimal("500.00"))
        assert (ready.echallan_no, ready.amount) == ("000000000123", Decimal("500.00"))
        assert "goa.html?demand=1" in ready.url
        # Stopped there: nothing typed, nothing pressed.
        assert page.page.locator("#txtCaptchaCode").input_value() == ""
        assert page.page.title() == "Fake Goa payment"
    finally:
        page.close()


@pytest.mark.parametrize(
    ("mode", "amount", "says", "maybe_started"),
    [
        ("pay-contested", "500", "contest it in court", False),
        ("pay-refused", "500", "Previous transaction is pending", True),
        ("pay-amount", "500", "different amount", True),
        ("pay-goa-amount", "500", "different amount", True),
        ("pay-no-gateway", "500", "not as expected", True),
        ("pay-asks", "500", "Do you really want this?", True),
        ("pay-dead", "500", "did not answer in time", True),
        ("pay-says", "500", "Challan Status Payment is closed today", True),
        ("pay-blocked", "500", "did not answer in time", True),
    ],
)
def test_payment_gives_up_when_unsure(
    provider, monkeypatch, mode, amount, says, maybe_started
):
    monkeypatch.setattr(challan_pay, "NEXT_PAGE_SECONDS", 2.0)
    page, _ = _found_page(provider, mode)
    try:
        with pytest.raises(ChallanSiteError) as error:
            page.prepare_payment(ONLINE, Decimal(amount))
        assert says in str(error.value)
        assert (challan_pay.MAYBE_STARTED in str(error.value)) is maybe_started
        if mode in ("pay-contested", "pay-refused", "pay-dead"):
            assert page.page.evaluate("() => window.paid") is False
    finally:
        page.close()


@pytest.mark.parametrize(
    "number", ["GA1234567890123456789", "GA12345678901234567", "X"]
)
def test_only_the_asked_payable_challan_is_ticked(provider, number):
    """A challan with a status message, part of a number, or an unknown one."""
    page, _ = _found_page(provider, "pay-ok")
    try:
        with pytest.raises(ChallanSiteError) as error:
            page.prepare_payment(number, Decimal(500))
        assert str(error.value) == challan_pay.NOT_PAYABLE
        assert page.page.locator(".row-checkbox:checked").count() == 0
    finally:
        page.close()


@pytest.mark.parametrize(
    ("url", "ok"),
    [
        ("https://echallanpg.goa.gov.in/haveechallan?x=1", True),
        ("http://echallanpg.goa.gov.in/haveechallan", False),
        ("https://echallanpg.goa.gov.in.example.com/", False),
        ("https://goa.gov.in/", False),
        ("file:///tmp/goa.html", False),
    ],
)
def test_payment_page_must_be_the_goa_site(url, ok):
    assert challan_pay._host_ok(url, (GOA_PAYMENT_HOST,), False) is ok
