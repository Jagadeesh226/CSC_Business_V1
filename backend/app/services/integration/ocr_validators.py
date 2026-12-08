"""Format checks for values read by OCR from Indian identity and vehicle
documents. Each ``clean_*`` returns the value in its normal form, or None
when it does not pass; none of them ever raises or logs the value.
"""

import re
from datetime import date
from decimal import Decimal, InvalidOperation

# --- Aadhaar: 12 digits, first digit 2-9, Verhoeff check digit -----------

# Verhoeff tables (dihedral group D5): multiplication, permutation, inverse.
_D = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
    [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
    [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
    [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
    [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
    [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
    [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
    [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
    [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
]
_P = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
    [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
    [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
    [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
    [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
    [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
    [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
]
_INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9]


def verhoeff_valid(digits: str) -> bool:
    """True when the last digit is the Verhoeff check digit of the rest."""
    if not digits.isdigit():
        return False
    c = 0
    for i, ch in enumerate(reversed(digits)):
        c = _D[c][_P[i % 8][int(ch)]]
    return c == 0


def verhoeff_digit(digits: str) -> str:
    """The check digit to append to ``digits`` (used to make test data)."""
    c = 0
    for i, ch in enumerate(reversed(digits)):
        c = _D[c][_P[(i + 1) % 8][int(ch)]]
    return str(_INV[c])


def clean_aadhaar(value: str | None) -> str | None:
    """'2345 6789 0124' -> '2345 6789 0124' when valid (shown in groups of 4)."""
    digits = re.sub(r"[\s-]", "", value or "")
    if len(digits) != 12 or not digits.isdigit() or digits[0] in "01":
        return None
    if not verhoeff_valid(digits):
        return None
    return f"{digits[:4]} {digits[4:8]} {digits[8:]}"


# --- PAN: AAAAA9999A, 4th letter is the holder type ----------------------

# P person, C company, H HUF, F firm, A AOP, T trust, B BOI, L local
# authority, J artificial juridical person, G government.
PAN_HOLDER_TYPES = "PCHFATBLJG"
_PAN = re.compile(rf"^[A-Z]{{3}}[{PAN_HOLDER_TYPES}][A-Z][0-9]{{4}}[A-Z]$")


def clean_pan(value: str | None) -> str | None:
    key = re.sub(r"[\s-]", "", (value or "").upper())
    return key if _PAN.match(key) else None


# --- Vehicle registration (incl. BH series) -------------------------------

# State/UT codes in use on number plates (old ones such as OR/UA kept).
STATE_CODES = frozenset(
    {
        "AN",
        "AP",
        "AR",
        "AS",
        "BR",
        "CG",
        "CH",
        "DD",
        "DL",
        "DN",
        "GA",
        "GJ",
        "HP",
        "HR",
        "JH",
        "JK",
        "KA",
        "KL",
        "LA",
        "LD",
        "MH",
        "ML",
        "MN",
        "MP",
        "MZ",
        "NL",
        "OD",
        "OR",
        "PB",
        "PY",
        "RJ",
        "SK",
        "TN",
        "TR",
        "TS",
        "UA",
        "UK",
        "UP",
        "WB",
    }
)
# KA01AB1234, KA01A1234, KA011234 (older), DL1CAB1234 (Delhi 1-digit RTO).
_REG = re.compile(r"^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$")
# Bharat series: 22BH1234AA (year, BH, 4 digits, 1-2 letters).
_BH = re.compile(r"^(\d{2})BH(\d{4})([A-Z]{1,2})$")


def clean_registration(value: str | None) -> str | None:
    """'ka 01 ab 1234' -> 'KA01AB1234' (letters and digits only)."""
    key = re.sub(r"[^A-Z0-9]", "", (value or "").upper())
    if _BH.match(key):
        return key
    m = _REG.match(key)
    if not m or m.group(1) not in STATE_CODES:
        return None
    # The last group is a 4-digit number on modern plates; allow 1-4.
    if int(m.group(4)) == 0:
        return None
    return key


# --- Driving licence ------------------------------------------------------

# Current form (Sarathi): SS RR YYYY NNNNNNN, e.g. 'KA01 20190001234'
# (state, 2-digit RTO, year of issue, 7-digit number; 15 characters).
# Older licences also show 'KA-0120190001234' or 'KA01/2019/0001234'.
_DL = re.compile(r"^([A-Z]{2})(\d{2})(\d{4})(\d{7})$")


def clean_licence(value: str | None) -> str | None:
    """'KA01 2019 0001234' -> 'KA01 20190001234' (the Sarathi form)."""
    key = re.sub(r"[^A-Z0-9]", "", (value or "").upper())
    m = _DL.match(key)
    if not m or m.group(1) not in STATE_CODES:
        return None
    year = int(m.group(3))
    if not 1950 <= year <= date.today().year:
        return None
    return f"{m.group(1)}{m.group(2)} {m.group(3)}{m.group(4)}"


# --- Dates ----------------------------------------------------------------

_MONTHS = {
    m: i
    for i, names in enumerate(
        [
            ("JAN", "JANUARY"),
            ("FEB", "FEBRUARY"),
            ("MAR", "MARCH"),
            ("APR", "APRIL"),
            ("MAY",),
            ("JUN", "JUNE"),
            ("JUL", "JULY"),
            ("AUG", "AUGUST"),
            ("SEP", "SEPT", "SEPTEMBER"),
            ("OCT", "OCTOBER"),
            ("NOV", "NOVEMBER"),
            ("DEC", "DECEMBER"),
        ],
        1,
    )
    for m in names
}
DATE_PATTERN = re.compile(
    r"(?<!\d)(\d{1,2})[\s./-]{1,2}(\d{1,2}|[A-Za-z]{3,9})[\s./-]{1,2}(\d{4})(?!\d)"
    r"|(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)"
)


def clean_date(value: str | None) -> str | None:
    """Indian day-first dates ('01/02/1990', '01-Feb-1990') -> ISO
    'YYYY-MM-DD', the form the date columns and the review screen use."""
    m = DATE_PATTERN.search(value or "")
    if not m:
        return None
    try:
        if m.group(4):
            y, mo, d = int(m.group(4)), int(m.group(5)), int(m.group(6))
        else:
            d, y = int(m.group(1)), int(m.group(3))
            raw = m.group(2)
            mo = int(raw) if raw.isdigit() else _MONTHS.get(raw.upper(), 0)
        parsed = date(y, mo, d)
    except ValueError:
        return None
    if not 1900 <= parsed.year <= 2100:
        return None
    return parsed.isoformat()


# --- Money ----------------------------------------------------------------

_AMOUNT = re.compile(
    r"(?<![\d,])(?<!\d\.)(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d{1,2}))?(?![\d])"
)


def clean_amount(value: str | None) -> str | None:
    """'Rs. 1,234.5' -> '1234.50' (a decimal string, 2 places)."""
    m = _AMOUNT.search((value or "").replace(" ", ""))
    if not m:
        return None
    try:
        amount = Decimal(m.group(1).replace(",", "") + "." + (m.group(2) or "0"))
    except InvalidOperation:
        return None
    if amount <= 0 or amount >= Decimal(10_000_000):
        return None
    return str(amount.quantize(Decimal("0.01")))
