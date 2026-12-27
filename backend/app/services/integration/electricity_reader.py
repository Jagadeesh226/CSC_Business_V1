"""The contract account number on a Goa electricity bill, from its text.

It is 11 digits and starts with 600 (the department's own e-bill page says
so), printed beside "Contract Account No" or "CA No". Other long numbers are
printed on a bill too (bill, meter and phone numbers), so a number is taken
without a doubt only when its own shape or its label says what it is;
otherwise it is returned as one a person must check.
"""

import re

from app.services.integration import ocr_fields as f
from app.services.integration.ocr_fields import NOT_FOUND, Found, Line

KEY = "contract_account"
_LABEL = re.compile(
    r"(?i)contract\s*(?:a\s*/?\s*c\b|acc(?:oun)?t|account)"
    r"|(?<![A-Za-z])C\.?\s?A\.?\s*(?:no|num|number|code)?\s*[.:\-#]"
    r"|(?<![A-Za-z])C\.?\s?A\.?\s*(?:no|num|number)(?![A-Za-z])"
)
_WHOLE = re.compile(r"(?<!\d)(?<!\d[.,/-])\d{11}(?![\d/-]|[.,]\d)")
_SPACED = re.compile(r"(?<!\d)\d(?:[ -]?\d){10}(?![ -]?\d)")
# Letters the engine confuses with digits, in a number that is mostly digits.
_LOOKALIKE = str.maketrans("OoQDIlSB", "00001158")
_MIXED = re.compile(r"(?<![A-Za-z0-9])[0-9OoQDIlSB]{11}(?![A-Za-z0-9])")


def _official(number: str) -> bool:
    return number.startswith("600")


def _numbers(text: str) -> list[tuple[str, bool]]:
    """(11 digits, read exactly as printed) in one text box."""
    found = [(m.group(), True) for m in _WHOLE.finditer(text)]
    if not found:
        found = [(re.sub(r"\D", "", m.group()), False) for m in _SPACED.finditer(text)]
    if not found:
        found = [
            (m.group().translate(_LOOKALIKE), False)
            for m in _MIXED.finditer(text)
            if sum(c.isdigit() for c in m.group()) >= 8
        ]
    return found


def read_account(lines: list[Line]) -> Found:
    lines = f.reading_order(lines)
    # number -> (labelled, exact, confidence), the best of its places.
    seen: dict[str, tuple[bool, bool, float]] = {}
    labelled_until = -1
    for i, line in enumerate(lines):
        label = _LABEL.search(line.text)
        if label:
            # The number follows in the same box or the next few (a table
            # may print the row's other labels in between): the first one.
            labelled_until = i + 4
        for number, exact in _numbers(line.text):
            best = (i <= labelled_until, exact, line.confidence)
            seen[number] = max(best, seen.get(number, best))
            labelled_until = -1
    if not seen:
        return NOT_FOUND
    official = {n: s for n, s in seen.items() if _official(n)}
    pool = official or {n: s for n, s in seen.items() if s[0]}
    if not pool:
        return NOT_FOUND
    number = max(pool, key=lambda n: pool[n])
    labelled, exact, confidence = pool[number]
    rivals = [n for n, s in pool.items() if n != number and s[0] == labelled]
    if official and exact and not rivals:
        return f.formatted(number, confidence)
    return f.uncertain(number, confidence)


def read_fields(lines, keys) -> dict[str, Found]:
    return {key: read_account(lines) if key == KEY else NOT_FOUND for key in keys}
