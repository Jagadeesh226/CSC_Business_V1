"""e-Challan look-up providers (View challan on a vehicle).

A provider opens one browser page per check (``open``), hands out the
site's CAPTCHA picture and submits the answer a PERSON typed. CAPTCHAs are
never solved by code. Nothing is ever paid: providers read, and when a
person asks for it they go as far as the page where that person pays.

CHALLAN_PROVIDER picks one:
- ``fake`` (default): canned answers, no internet, for development and
  tests. See ``FakeChallanProvider``.
- ``echallan``: the government site in headless Chromium
  (``challan_site.EChallanProvider``); used by the background worker only.
"""

import io
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import Literal, Protocol
from zoneinfo import ZoneInfo

INDIA = ZoneInfo("Asia/Kolkata")
MAX_PICTURES_PER_CHALLAN = 10
GOA_PAYMENT_HOST = "echallanpg.goa.gov.in"

Outcome = Literal["found", "no_records", "wrong_captcha", "failed"]


class ChallanSiteError(Exception):
    """The site could not be used (not reachable, page changed). The message
    is ours and safe to show."""


@dataclass
class FoundChallan:
    challan_no: str
    challan_date: datetime | None = None
    state: str | None = None
    department: str | None = None
    office: str | None = None
    amount: Decimal | None = None
    status: str | None = None
    payment_kind: Literal["status", "verify", "payable"] | None = None
    payment_text: str | None = None  # the site's message, at most 500 letters
    pictures: list[bytes] = field(default_factory=list)  # JPEG/PNG bytes


@dataclass
class ChallanResult:
    outcome: Outcome
    message: str | None = None  # the site's message (no_records / failed)
    items: list[FoundChallan] = field(default_factory=list)


@dataclass
class PreparedPayment:
    """A payment waiting on the Goa payment page for a person to pay it."""

    echallan_no: str
    amount: Decimal
    url: str | None = None  # that page with the number filled in, if known


class ChallanSession(Protocol):
    def captcha(self) -> bytes:
        """The CAPTCHA picture shown now (PNG)."""

    def new_captcha(self) -> bytes:
        """Ask the site for another CAPTCHA picture and return it."""

    def submit(
        self, answer: str, between: Callable[[], None] | None = None
    ) -> ChallanResult:
        """Type the person's answer and read the result. After
        ``wrong_captcha`` the page shows a new CAPTCHA (``captcha``).
        ``between`` is called between challan rows while pictures are read,
        so the caller can serve other checks meanwhile."""

    def prepare_payment(self, challan_no: str, amount: Decimal) -> PreparedPayment:
        """After ``found``: go on to the page where a person pays this
        challan. The page is of no use for anything else afterwards."""

    def close(self) -> None: ...


class ChallanProvider(Protocol):
    def open(self, registration: str) -> ChallanSession:
        """Open the look-up page with the vehicle number typed in."""

    def shutdown(self) -> None:
        """Close the browser (if any)."""


# ---------- reading the site's text ----------

_AMOUNT = re.compile(r"[^0-9.]")
_DATE = re.compile(r"(\d{4}-\d{2}-\d{2})(?:\D+(\d{1,2}:\d{2}(?::\d{2})?))?")
_DMY = re.compile(r"(\d{2})[-/](\d{2})[-/](\d{4})(?:\D+(\d{1,2}:\d{2}(?::\d{2})?))?")


def parse_amount(text: str | None) -> Decimal | None:
    """'₹2,000' -> Decimal('2000'); None when there is no number."""
    cleaned = _AMOUNT.sub("", text or "").strip(".")
    if not cleaned:
        return None
    try:
        return Decimal(cleaned).quantize(Decimal("0.01"))
    except InvalidOperation:
        return None


def _time_parts(raw: str | None) -> tuple[int, int, int]:
    if not raw:
        return 0, 0, 0
    parts = [int(p) for p in raw.split(":")] + [0, 0]
    return parts[0], parts[1], parts[2]


def parse_date(text: str | None) -> datetime | None:
    """'2026-11-02\\n10:15:00' (or DD-MM-YYYY) -> India time."""
    text = text or ""
    try:
        if m := _DATE.search(text):
            day = datetime.strptime(m.group(1), "%Y-%m-%d")
            h, mi, s = _time_parts(m.group(2))
        elif m := _DMY.search(text):
            day = datetime(int(m.group(3)), int(m.group(2)), int(m.group(1)))
            h, mi, s = _time_parts(m.group(4))
        else:
            return None
        return day.replace(hour=h, minute=mi, second=s, tzinfo=INDIA)
    except ValueError:
        return None


def classify_message(text: str) -> Outcome:
    """A pop-up or toast after submitting: what does it mean?"""
    lower = " ".join(text.lower().split())
    if "captcha" in lower:
        return "wrong_captcha"
    if re.search(r"no\s*record|not\s*found|no\s*challan|no\s*pending", lower):
        return "no_records"
    if "invalid" in lower and not re.search(r"vehicle|number|registration", lower):
        return "wrong_captcha"
    return "failed"


# ---------- fake provider ----------


def _png_with_text(text: str, size=(160, 60)) -> bytes:
    from PIL import Image, ImageDraw

    image = Image.new("RGB", size, (235, 240, 250))
    draw = ImageDraw.Draw(image)
    draw.text((20, 22), text, fill=(20, 40, 120))
    out = io.BytesIO()
    image.save(out, format="PNG")
    return out.getvalue()


def _jpeg_with_text(text: str) -> bytes:
    from PIL import Image, ImageDraw

    image = Image.new("RGB", (320, 200), (90, 110, 130))
    ImageDraw.Draw(image).text((20, 90), text, fill=(255, 255, 255))
    out = io.BytesIO()
    image.save(out, format="JPEG", quality=70)
    return out.getvalue()


FAKE_WRONG_ANSWER = "WRONG"


class FakeChallanSession:
    """Canned answers by the vehicle number's last digit:

    - ends in 0: no records;
    - ends in 9: the site fails ("Service temporarily unavailable");
    - otherwise two pending challans (Rs 2,000 with two pictures and
      Rs 500 with none), total Rs 2,500.

    The answer ``WRONG`` (any case) is a wrong CAPTCHA; any other is right.
    """

    def __init__(self, registration: str) -> None:
        self.registration = registration
        self.rounds = 1
        self.closed = False

    def captcha(self) -> bytes:
        return _png_with_text(f"TEST{self.rounds}")

    def new_captcha(self) -> bytes:
        self.rounds += 1
        return self.captcha()

    def submit(
        self, answer: str, between: Callable[[], None] | None = None
    ) -> ChallanResult:
        if answer.strip().upper() == FAKE_WRONG_ANSWER:
            self.rounds += 1
            return ChallanResult("wrong_captcha", "Invalid Captcha")
        last = self.registration[-1:]
        if last == "0":
            return ChallanResult("no_records", "No Records Found")
        if last == "9":
            return ChallanResult("failed", "Service temporarily unavailable")
        if between is not None:
            between()  # as the real site does between rows
        return ChallanResult(
            "found",
            items=[
                FoundChallan(
                    challan_no="GA0000000000000000001",
                    challan_date=datetime(2026, 11, 2, 10, 15, tzinfo=INDIA),
                    state="GA",
                    department="Traffic Police",
                    office="Test Traffic Cell",
                    amount=Decimal("2000.00"),
                    status="Pending",
                    payment_kind="status",
                    payment_text=(
                        "The challan has been sent to court TEST COURT AT PANAJI on "
                        "2026-11-10 Please dispose the challan in court"
                    ),
                    pictures=[_jpeg_with_text("Picture 1"), _jpeg_with_text("2")],
                ),
                FoundChallan(
                    challan_no="GA0000000000000000002",
                    challan_date=datetime(2026, 12, 1, 18, 40, tzinfo=INDIA),
                    state="GA",
                    department="Transport",
                    office="Test RTO",
                    amount=Decimal("500.00"),
                    status="Pending",
                    payment_kind="payable",
                ),
            ],
        )

    def prepare_payment(self, challan_no: str, amount: Decimal) -> PreparedPayment:
        return PreparedPayment(
            echallan_no="000000000002",
            amount=amount,
            url=f"https://{GOA_PAYMENT_HOST}/HaveEchallan?test=1",
        )

    def close(self) -> None:
        self.closed = True


class FakeChallanProvider:
    def __init__(self) -> None:
        self.opened: list[FakeChallanSession] = []

    def open(self, registration: str) -> FakeChallanSession:
        session = FakeChallanSession(registration)
        self.opened.append(session)
        return session

    def shutdown(self) -> None:
        pass


def make_provider() -> ChallanProvider:
    from app.core.config import get_settings

    settings = get_settings()
    if settings.challan_provider == "echallan":
        from app.services.integration.challan_site import EChallanProvider

        return EChallanProvider(
            settings.challan_entry_url,
            allowed_hosts=settings.challan_allowed_host_list,
        )
    return FakeChallanProvider()
