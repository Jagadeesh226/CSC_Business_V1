"""The real e-Challan provider (Playwright) against local fixture pages.

tests/fixtures/echallan/*.html imitate the structure of the government site
(fake data). They are opened from file://: no test touches the internet.
Skipped only when Chromium for Playwright is not installed on this machine
(``uv run playwright install --only-shell chromium``).
"""

from datetime import datetime
from decimal import Decimal
from pathlib import Path

import pytest

from app.services.integration.challan import (
    INDIA,
    ChallanSiteError,
    classify_message,
    parse_amount,
    parse_date,
)
from app.services.integration.challan_site import EChallanProvider, decode_data_uri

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


def test_found_with_wrong_captcha_first_and_pictures(provider):
    page = provider.open("GA07AB1234")
    try:
        first = page.captcha()
        assert first.startswith(PNG)
        wrong = page.submit("WRONG")
        assert wrong.outcome == "wrong_captcha"
        second = page.captcha()
        assert second.startswith(PNG) and second != first
        third = page.new_captcha()
        assert third != second
        # The fixture's CAPTCHAs come in order: AB12C, XY34Z, QW56E.
        result = page.submit("QW56E")
        assert result.outcome == "found", result
        assert [i.challan_no for i in result.items] == [
            "GA1234567890123456789",
            "GA1234567890123456790",
            "MH9876543210987654321",
        ]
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
        assert [len(i.pictures) for i in result.items] == [2, 0, 1]
        assert all(p.startswith(JPEG) for i in result.items for p in i.pictures)
        assert result.items[0].pictures[0] != result.items[0].pictures[1]
        # Read only: the pay button was never pressed.
        assert page.page.evaluate("window.paid") is False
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
