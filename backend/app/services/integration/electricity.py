"""The Goa electricity payment site: what it says about one bill.

A provider is given a contract account number, types it on the payment
site's page and returns what the site shows. Nothing is ever paid.

ELECTRICITY_PROVIDER picks one:
- ``fake``: invented answers, no internet (development and tests). See
  ``FakeElectricityProvider``.
- ``goa``: the payment site behind "HDFC Bank" on
  goaelectricity.gov.in/pay-online, in headless Chromium
  (``electricity_site.GoaElectricityProvider``); used by the background
  worker only.
Empty means ``goa`` in production and ``fake`` elsewhere, so made-up bills
can never be shown to staff at the centre.
"""

import re
import unicodedata
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any, Literal, Protocol
from zoneinfo import ZoneInfo

INDIA = ZoneInfo("Asia/Kolkata")
ACCOUNT = re.compile(r"\d{11}")
MAX_VALUE = 200

Kind = Literal["text", "amount", "date"]


@dataclass(frozen=True)
class Field:
    key: str
    label: str  # the site's own words
    source: str  # the site's name for it
    kind: Kind = "text"


# Everything the site shows, in its order.
FIELDS = (
    Field("contract_account", "Contract account no.", "ContractAccount"),
    Field("bill_category", "Bill category", "BillCategory"),
    Field("name", "Name", "Name"),
    Field("bill_no", "Bill no.", "BillNo"),
    Field("bill_period", "Bill period", "BillPeriod"),
    Field("bill_date", "Bill date", "Issue_date", "date"),
    Field("due_date", "Due date", "Due_Date", "date"),
    Field("bill_amount", "Bill amount", "Bill_Amount", "amount"),
    Field("electricity_duty", "Electricity duty", "ElectricityDuty", "amount"),
    Field("public_lighting_duty", "Public lighting duty", "PLDuty", "amount"),
    Field("sale_of_power", "Sale of power", "saleofpower", "amount"),
    Field("fppca_amount", "FPPCA amount", "NotificationNumber", "amount"),
    Field("old_consumer_key", "Old consumer key", "OldConsumerKey"),
    Field("payment_channel", "Payment channel", "PaymentChannel"),
    Field("sub_division", "Sub division", "Sub_div"),
    Field("division", "Division", "div"),
    Field("mobile", "Mobile", "Mobile"),
    Field("email", "Email", "Email"),
)

NOT_RESPONDED = "The electricity site did not respond. Please try again."
NOT_FOUND = (
    "The electricity site does not know this contract account number. "
    "Check it with the bill and try again."
)
PAGE_CHANGED = (
    "The electricity site did not show what was expected (it may have "
    "changed). Please check on the website directly."
)
OTHER_ACCOUNT = "The electricity site answered for another account. Please try again."


class ElectricitySiteError(Exception):
    """No bill: not found, or the site could not be used. The message is
    ours and safe to show."""


@dataclass
class FoundBill:
    """``details``: the site's text by our field keys, empty ones left out."""

    details: dict[str, str] = field(default_factory=dict)

    @property
    def name(self) -> str | None:
        return self.details.get("name")

    @property
    def bill_no(self) -> str | None:
        return self.details.get("bill_no")

    @property
    def bill_date(self) -> date | None:
        return parse_date(self.details.get("bill_date"))

    @property
    def due_date(self) -> date | None:
        return parse_date(self.details.get("due_date"))

    @property
    def amount(self) -> Decimal | None:
        return parse_amount(self.details.get("bill_amount"))


class ElectricityProvider(Protocol):
    name: str

    def find(self, contract_account: str) -> FoundBill:
        """The account's bill, or ``ElectricitySiteError``."""
        ...


# ---------- reading the site's words ----------

_EMPTY = {"", "-", "--", "na", "n/a", "nil", "null", "none", "undefined"}
_YMD = re.compile(r"(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)")
_COMPACT = re.compile(r"((?:19|20)\d{2})(\d{2})(\d{2})(?:\d{6})?")
_DMY = re.compile(
    r"(\d{1,2})[\s\-/.]+(\d{1,2}|[A-Za-z]{3,9})[\s\-/.,]+(\d{4}|\d{2})(?!\d)"
)
_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun")
_MONTHS += ("jul", "aug", "sep", "oct", "nov", "dec")


def clean(value: Any) -> str | None:
    """One value of the site as plain text on one line; None when empty."""
    if value is None or isinstance(value, bool | dict | list):
        return None
    text = "".join(
        " " if ch.isspace() else ch
        for ch in str(value)
        if ch.isspace() or not unicodedata.category(ch).startswith("C")
    )
    text = " ".join(text.split())[:MAX_VALUE]
    return None if text.lower() in _EMPTY else text


def parse_date(value: str | None) -> date | None:
    """The site's dates, day first as in India ('05/01/2027', '5-Jan-27'),
    or year first ('2027-01-05', '20270105'). None when it is not one: a
    date is never guessed."""
    value = (value or "").strip()
    try:
        if (m := _COMPACT.fullmatch(value)) or (m := _YMD.match(value)):
            parsed = date(int(m[1]), int(m[2]), int(m[3]))
        elif m := _DMY.match(value):
            if m[2].isdigit():
                month = int(m[2])
            else:
                month = _MONTHS.index(m[2][:3].lower()) + 1
            year = int(m[3]) + (2000 if len(m[3]) == 2 else 0)
            parsed = date(year, month, int(m[1]))
        else:
            return None
    except ValueError:
        return None
    return parsed if 2000 <= parsed.year <= 2100 else None


def parse_amount(value: str | None) -> Decimal | None:
    """'Rs. 1,234.5' -> 1234.50; a minus before or after ('12.00-') means
    money the consumer is owed. None when it is not an amount."""
    text = re.sub(r"(?i)^(rs\.?|inr|\u20b9)\s*", "", (value or "").strip())
    text = text.replace(",", "").replace(" ", "")
    if text.endswith("-"):
        text = "-" + text[:-1]
    if not re.fullmatch(r"-?\d{1,10}(\.\d+)?", text):
        return None
    try:
        amount = Decimal(text).quantize(Decimal("0.01"))
    except InvalidOperation:
        return None
    return amount if abs(amount) < Decimal(10_000_000_000) else None


def read_answer(answer: Any, contract_account: str) -> FoundBill:
    """The site's JSON answer to a search. ``Status`` is "Success", or the
    site's words for why there is no bill."""
    if isinstance(answer, list) and len(answer) == 1:
        answer = answer[0]
    if not isinstance(answer, dict):
        raise ElectricitySiteError(PAGE_CHANGED)
    status = clean(answer.get("Status")) or ""
    if status.lower() != "success":
        if not status:
            raise ElectricitySiteError(PAGE_CHANGED)
        if re.search(r"(?i)correct\s+CA|invalid|not\s+found|not\s+exist", status):
            raise ElectricitySiteError(NOT_FOUND)
        # Its own words: something we have not met ("No bill due").
        raise ElectricitySiteError(f'The electricity site says: "{status[:150]}"')
    details = {}
    for f in FIELDS:
        value = clean(answer.get(f.source))
        if value is not None:
            details[f.key] = value
    shown = re.sub(r"\D", "", details.get("contract_account", ""))
    if shown and shown.lstrip("0") != contract_account.lstrip("0"):
        raise ElectricitySiteError(OTHER_ACCOUNT)
    details["contract_account"] = contract_account
    if not details.get("name") and not details.get("bill_amount"):
        raise ElectricitySiteError(PAGE_CHANGED)
    return FoundBill(details)


# ---------- fake provider ----------


class FakeElectricityProvider:
    """Invented bills for development and tests.

    The last two digits of the number are the days until the bill is due
    (60012345610: ten days from today). 60000000000 is a number the site
    does not know, and one starting 60099 finds the site down."""

    name = "fake"

    def find(self, contract_account: str) -> FoundBill:
        if contract_account == "60000000000":
            return read_answer(
                {"Status": "Please enter the correct CA number"}, contract_account
            )
        if contract_account.startswith("60099"):
            raise ElectricitySiteError(NOT_RESPONDED)
        today = datetime.now(INDIA).date()
        due = today + timedelta(days=int(contract_account[-2:]))
        return read_answer(
            {
                "Status": "Success",
                "ContractAccount": contract_account,
                "BillCategory": "LTD Domestic",
                "Name": f"SAMPLE CONSUMER {contract_account[-4:]}",
                "BillNo": f"9{contract_account[3:]}",
                "BillPeriod": "Nov 2026 - Dec 2026",
                "Issue_date": (due - timedelta(days=15)).strftime("%d/%m/%Y"),
                "Due_Date": due.strftime("%d/%m/%Y"),
                "OldConsumerKey": "SAMPLE/0001",
                "PaymentChannel": "Online",
                "Bill_Amount": "1250.50",
                "ElectricityDuty": "75.00",
                "PLDuty": "12.50",
                "saleofpower": "1100.00",
                "NotificationNumber": "63.00",
                "Sub_div": "Sample Sub Division",
                "div": "Sample Division",
                "Mobile": "9000000000",
                "Email": "",
            },
            contract_account,
        )


def get_provider() -> ElectricityProvider:
    from app.core.config import get_settings

    if get_settings().effective_electricity_provider == "goa":
        # Only the worker opens the site: the API never loads a browser.
        from app.services.integration.electricity_site import GoaElectricityProvider

        return GoaElectricityProvider()
    return FakeElectricityProvider()
