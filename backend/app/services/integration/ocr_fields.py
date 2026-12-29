"""Field readers: turn OCR text lines into document fields.

Input is the page's text lines in reading order, each with the engine's
confidence. Each document type (by code) has readers for the keys it is
known to list; any other key gets the generic "Label: value" / next-line
reader, so every key gets a best effort or "not found".

Confidence rules (the review screen flags anything below
``LOW_CONFIDENCE``; owner rule, 8 Dec 2026: only values backed by a real
check may look confident):
- ``checked``: a check that catches a single wrong character (Aadhaar
  Verhoeff, the Secure QR's last 4 digits). Raised by ``VALIDATED_BONUS``,
  but never lifted across ``LOW_CONFIDENCE``: an unsure reading stays
  flagged however well it checks.
- ``formatted``: a format check that a misread character can still pass
  (PAN, registration, VIN, licence, a real date, an amount): the engine's
  own confidence, never raised.
- ``uncertain``: no check at all (names, addresses, engine, policy and
  consumer numbers, anything from the generic reader), or found by
  position, fixed up, or one of several candidates: always capped below
  ``LOW_CONFIDENCE``, so a person confirms it. Names read from a labelled
  line are capped too: no check can catch a wrong letter in a name.
- Aadhaar numbers failing Verhoeff (or starting with 0/1) are still
  returned at ``FAILED_CHECK`` or less, so staff fix one digit instead of
  typing twelve.
"Not found" is ``(None, None)``: a reader never guesses.

Nothing here logs; values and text never leave these functions except as
the return value.
"""

import re
from collections.abc import Callable
from dataclasses import dataclass, replace

from app.services.integration import ocr_validators as v

LOW_CONFIDENCE = 0.80  # same threshold as app.workers.ocr_handler
UNCERTAIN = 0.79  # the cap for uncertain values: always flagged
QR_CONFIDENCE = 0.99
VALIDATED_BONUS = 0.10
MISMATCH = 0.40  # e.g. Aadhaar printed number vs the QR's last 4 digits
FAILED_CHECK = 0.40  # e.g. 12 digits read that fail the Verhoeff check


@dataclass(frozen=True)
class Line:
    text: str
    confidence: float
    x0: float = 0
    y0: float = 0
    x1: float = 0
    y1: float = 0


Found = tuple[str | None, float | None]
NOT_FOUND: Found = (None, None)


def checked(value: str, confidence: float) -> Found:
    """Passed a check that catches single-character errors."""
    if confidence < LOW_CONFIDENCE:
        return uncertain(value, confidence)
    return value, round(min(0.99, confidence + VALIDATED_BONUS), 3)


def formatted(value: str | None, confidence: float) -> Found:
    """Passed a format check only: the engine's confidence, not raised."""
    return plain(value, confidence)


def uncertain(value: str | None, confidence: float) -> Found:
    if value is None:
        return NOT_FOUND
    return value, round(min(UNCERTAIN, confidence), 3)


def plain(value: str | None, confidence: float) -> Found:
    if value is None:
        return NOT_FOUND
    return value, round(min(0.99, confidence), 3)


# --- reading order --------------------------------------------------------


def reading_order(lines: list[Line]) -> list[Line]:
    """Rows top to bottom (boxes whose vertical centres are close form one
    row), left to right within a row."""
    if not lines:
        return []
    heights = sorted(max(1.0, ln.y1 - ln.y0) for ln in lines)
    tolerance = heights[len(heights) // 2] * 0.5
    rows: list[list[Line]] = []
    for ln in sorted(lines, key=lambda ln: (ln.y0 + ln.y1) / 2):
        centre = (ln.y0 + ln.y1) / 2
        if rows:
            row = rows[-1]
            row_centre = sum((r.y0 + r.y1) / 2 for r in row) / len(row)
            if abs(centre - row_centre) <= tolerance:
                row.append(ln)
                continue
        rows.append([ln])
    return [ln for row in rows for ln in sorted(row, key=lambda ln: ln.x0)]


# --- where a value stands -------------------------------------------------

BELOW = 2.6  # a value starts at most this many label heights under it


def box_height(ln: Line) -> float:
    return max(1.0, ln.y1 - ln.y0)


def box_middle(ln: Line) -> float:
    return (ln.y0 + ln.y1) / 2


def same_row(a: Line, b: Line) -> bool:
    return abs(box_middle(a) - box_middle(b)) <= 0.6 * min(box_height(a), box_height(b))


def right_of(lines: list[Line], ln: Line) -> Line | None:
    row = [o for o in lines if o is not ln and same_row(o, ln)]
    right = [o for o in row if o.x0 >= ln.x1 - box_height(ln)]
    return min(right, key=lambda o: o.x0, default=None)


def left_of(lines: list[Line], ln: Line) -> Line | None:
    row = [o for o in lines if o is not ln and same_row(o, ln)]
    left = [o for o in row if o.x1 <= ln.x0 + box_height(ln)]
    return max(left, key=lambda o: o.x1, default=None)


def under(lines: list[Line], ln: Line, reach: float = BELOW) -> Line | None:
    """The nearest box under ``ln`` in the same column."""
    height = box_height(ln)
    column = [
        o
        for o in lines
        if o is not ln
        and box_middle(o) > box_middle(ln) + 0.6 * height
        and o.y0 - ln.y1 <= reach * height
        and o.x0 < ln.x1
        and o.x1 > ln.x0
    ]
    if not column:
        return None
    top = min(box_middle(o) for o in column)
    # Of boxes on the same row, the one that starts nearest to the label.
    return min(
        (o for o in column if box_middle(o) - top <= 0.5 * height),
        key=lambda o: abs(o.x0 - ln.x0),
    )


def over(lines: list[Line], ln: Line, reach: float = BELOW) -> Line | None:
    """The nearest box above ``ln`` in the same column."""
    height = box_height(ln)
    column = [
        o
        for o in lines
        if o is not ln
        and box_middle(o) < box_middle(ln) - 0.6 * height
        and ln.y0 - o.y1 <= reach * height
        and o.x0 < ln.x1
        and o.x1 > ln.x0
    ]
    if not column:
        return None
    low = max(box_middle(o) for o in column)
    return min(
        (o for o in column if low - box_middle(o) <= 0.5 * height),
        key=lambda o: abs(o.x0 - ln.x0),
    )


def values_only(lines: list[Line]) -> list[Line]:
    """Without the boxes that hold only a colon or a dash: they stand
    between a label and its value."""
    return [ln for ln in lines if ln.text.strip(SEPARATORS + "=")]


# --- label helpers --------------------------------------------------------

SEPARATORS = " :;-.|/"


# The start of a line, allowing a short prefix before a label: up to 12
# non-letters ("- Name", "/ Name"), or the residue of a dropped script
# ending in "/" ("xx / Address:" from "पता / Address:"). A label inside a
# longer title ("Address proof (electricity bill)") still does not match.
LINE_START = r"^(?:[^A-Za-z0-9]{0,12}|[^/]{0,12}/\s*)"


def label_regex(*labels: str, start: bool = False) -> re.Pattern:
    """``start``: the label must begin the line (so a title such as
    "Address proof" or "Father's Name" is not taken for "Name")."""
    alternatives = "|".join(
        r"\s*".join(re.escape(word) for word in label.split()) for label in labels
    )
    anchor = LINE_START if start else r"(?<![A-Za-z])"
    return re.compile(rf"(?i){anchor}(?:{alternatives})(?![A-Za-z])")


def after_label(
    lines: list[Line],
    pattern: re.Pattern,
    accept: Callable[[str], bool] = lambda s: bool(s.strip()),
    skip: re.Pattern | None = None,
    lookahead: int = 2,
) -> tuple[str, float] | None:
    """The value after a label: the rest of the same box, else the next
    boxes (same row first, then following rows), up to ``lookahead``."""
    for i, ln in enumerate(lines):
        if skip is not None and skip.search(ln.text):
            continue
        m = pattern.search(ln.text)
        if not m:
            continue
        rest = ln.text[m.end() :].strip(SEPARATORS)
        if rest and accept(rest):
            return rest, ln.confidence
        for nxt in lines[i + 1 : i + 1 + lookahead]:
            text = nxt.text.strip(SEPARATORS)
            if text and accept(text):
                return text, nxt.confidence
    return None


# Printed words that are never a name. Short ones only as whole words:
# RICARDO has a CARD in it, DOBARIYA a DOB, INDIANA an INDIA.
_NAME_STOP = re.compile(
    r"(?i)GOVT|GOVERNMENT|INDIA\b|INCOME|\bTAX\b|DEPARTMENT|AADHAAR|AADHAR|UNIQUE|"
    r"AUTHORITY|IDENTIFICATION|PERMANENT|ACCOUNT|NUMBER|\bCARD\b|"
    r"(?:PAN|IDENTITY|SMART|RATION)CARD|SIGNATURE|"
    r"\bMALE\b|\bFEMALE\b|\bDOB\b|BIRTH|ADDRESS\b|LICENCE|LICENSE|UNION\b|STATE\b|"
    r"\bVID\b|ISSUE|DOWNLOAD|ENROL|FATHER|NAME\b"
)
_NAME_CHARS = re.compile(r"^[A-Za-z][A-Za-z .']{1,98}[A-Za-z.]$")


def looks_like_name(text: str) -> bool:
    words = text.split()
    return (
        bool(_NAME_CHARS.match(text.strip()))
        and 1 <= len(words) <= 6
        and not _NAME_STOP.search(text)
    )


def clean_name(text: str) -> str | None:
    name = " ".join(text.replace("_", " ").split()).strip(SEPARATORS + ",")
    return name if looks_like_name(name) else None


def _dates(lines: list[Line]) -> list[tuple[str, float, int]]:
    found = []
    for i, ln in enumerate(lines):
        for m in v.DATE_PATTERN.finditer(ln.text):
            iso = v.clean_date(m.group(0))
            if iso:
                found.append((iso, ln.confidence, i))
    return found


# What a date is, by the words before it. A paper prints several (issued,
# from, tested on, to): an expiry date is never taken from a start or from
# another date's label.
_ROLE = re.compile(
    r"(?i)(?<![A-Za-z])(?:"
    r"(?P<start>from|start(?:s|ing|ed)?|commenc\w*|incept\w*|beg[iu]n\w*|"
    r"effective|w\.?\s?e\.?\s?f)"
    r"|(?P<end>valid(?:ity)?|up\s*to|to|till|until|expir\w*|end(?:s|ing)?|"
    r"midnight|thru|through)"
    r"|(?P<other>issu(?:e|ed|ance|ing)|birth|d\.?\s?o\.?\s?[bi]|"
    r"test(?:ed|ing)?|regn?|regd|registration|bill|due|print(?:ed)?|paid|"
    r"pay(?:ment|able)?|receipt|invoice|proposal|purchased?|mfg|mfd|"
    r"manufactur\w*|sign(?:ed)?|previous|prev|reading|application|"
    r"generated|download(?:ed)?)"
    r")(?![A-Za-z])"
)
_DATE_WORD = re.compile(r"(?i)(?<![A-Za-z])(?:dated?|dt)(?![A-Za-z])")


def date_role(text: str) -> str | None:
    """'start', 'end' or 'other' by the last such word in the text before a
    date ("Valid From" is a start); a bare "Date" is another date."""
    found = [m.lastgroup for m in _ROLE.finditer(text)]
    if found:
        return found[-1]
    return "other" if _DATE_WORD.search(text) else None


_FILLER = re.compile(
    r"(?i)(?<![A-Za-z])(?:of|the|on|in|at|for|first|last|next|this|policy|"
    r"insurance|certificate|licen[cs]e|permit|vehicle|cover|hrs?|hours|time|nt|tr)"
    r"(?![A-Za-z])"
)


def label_role(text: str) -> str | None:
    """``date_role`` of a box that is nothing but a date's label ("Date of
    Testing"), not of a value that has such a word in it ("12 Test Road")."""
    rest = _FILLER.sub(" ", _DATE_WORD.sub(" ", _ROLE.sub(" ", text)))
    return None if re.search(r"[A-Za-z0-9]", rest) else date_role(text)


def _dates_in(text: str) -> list[tuple[str, str]]:
    """(date, the words before it) for every real date in a box."""
    found, last = [], 0
    for m in v.DATE_PATTERN.finditer(text):
        iso = v.clean_date(m.group(0))
        if iso:
            found.append((iso, text[last : m.start()]))
        last = m.end()
    return found


def _tail(text: str) -> str:
    """What follows the last date in a box: a label for the next box."""
    last = 0
    for m in v.DATE_PATTERN.finditer(text):
        last = m.end()
    return text[last:]


def _own_dates(text: str, pattern: re.Pattern, end: bool) -> list[str]:
    """The dates in ``text`` that may belong to the label: not one with
    another date's words before it."""
    allowed = (None, "end") if end else (None,)
    return [
        iso
        for iso, before in _dates_in(text)
        if date_role(before) in allowed or pattern.search(before)
    ]


def _elsewhere(lines: list[Line], box: Line, label: Line, end: bool) -> bool:
    """The box is the value of another date's label, to its left."""
    left = left_of(lines, box)
    if left is None or left is label:
        return False
    role = label_role(_tail(left.text))
    return role is not None and not (end and role == "end")


def _value_boxes(lines: list[Line], i: int):
    """(box, sure): where the value of the label in box ``i`` may stand:
    to its right, under it; else (unsure) one of the next two boxes in
    reading order. Lines without positions: the next two."""
    label = lines[i]
    after = lines[i + 1 : i + 3]
    if label.x1 <= label.x0:
        yield from ((box, True) for box in after)
        return
    placed = [b for b in (right_of(lines, label), under(lines, label)) if b]
    yield from ((box, True) for box in placed)
    yield from ((box, False) for box in after if box not in placed)


# A value of its own after the label ("Valid Upto: As per Fitness"): a date
# in another box is then hardly this label's.
_OTHER_VALUE = re.compile(r":\s*[A-Za-z]{2,}")


def labelled_dates(lines: list[Line], pattern: re.Pattern, end: bool = False):
    """(date, confidence, sure) for every label found, in reading order:
    the date in the label's own box, else in the box to its right or under
    it. ``end``: an expiry date is wanted (the latest one in a box)."""
    lines = values_only(lines)
    for i, ln in enumerate(lines):
        m = pattern.search(ln.text)
        if not m:
            continue
        rest = ln.text[m.end() :]
        found = _own_dates(rest, pattern, end)
        if found:
            yield (max(found) if end else found[0]), ln.confidence, True
            continue
        for box, sure in _value_boxes(lines, i):
            found = _own_dates(box.text, pattern, end)
            if found and not _elsewhere(lines, box, ln, end):
                sure = sure and not _OTHER_VALUE.search(rest)
                yield (max(found) if end else found[0]), box.confidence, sure
                break


def date_after(lines: list[Line], pattern: re.Pattern, latest: bool = False) -> Found:
    """The date of the first label that has one (see ``labelled_dates``);
    ``latest``: an expiry date. Flagged when only the reading order says it
    belongs to the label."""
    for iso, conf, sure in labelled_dates(lines, pattern, end=latest):
        return formatted(iso, conf) if sure else uncertain(iso, conf)
    return NOT_FOUND


_PERIOD = re.compile(
    r"(?i)period\s*of\s*(?:insurance|cover|validity)|policy\s*period|"
    r"cover(?:age)?\s*period|period\s*from\b|\bvalid\s*from\b|"
    r"\beffective\s*from\b|\bvalidity\s*period\b"
)
PERIOD_BOXES = 6  # how many boxes after its label a period may run on
PERIOD_REACH = 5.0  # ... and how many label heights below it


def _placed_role(lines: list[Line], box: Line) -> str | None:
    """What a date alone in its box is: by the label to its left, else by
    its column's heading (over the dates of the rows between)."""
    left = left_of(lines, box)
    role = label_role(_tail(left.text)) if left is not None else None
    if role:
        return role
    head = over(lines, box)
    for _ in range(3):
        if head is None or not v.DATE_PATTERN.search(head.text):
            break
        head = over(lines, head)
    return date_role(_tail(head.text)) if head is not None else None


def period_end(lines: list[Line]) -> Found:
    """The end of a printed period, in one box ("02/01/2026 To
    01/01/2027") or over the next ones ("From: ..." / "To: ...", or
    columns). A start date alone is never the answer; an end that nothing
    names as such is flagged."""
    lines = values_only(lines)
    for i, ln in enumerate(lines):
        m = _PERIOD.search(ln.text)
        if not m:
            continue
        found: list[tuple[str, float, str | None]] = []
        for box in lines[i : i + 1 + PERIOD_BOXES]:
            text = box.text[m.start() :] if box is ln else box.text
            if box is not ln:
                if box.y0 - ln.y1 > PERIOD_REACH * box_height(ln):
                    break
                if found and _PERIOD.search(text):
                    break  # the next period (third party cover)
            here = [d for d in _dates_in(text) if date_role(d[1]) != "other"]
            if len(here) > 1 and here[-1][0] > here[0][0]:
                return formatted(max(iso for iso, _ in here), box.confidence)
            for iso, before in here:
                role = date_role(before)
                if role is None and box is not ln:
                    role = _placed_role(lines, box)
                if role != "other":
                    found.append((iso, box.confidence, role))
            if len({iso for iso, _, _ in found}) > 1:
                break
        ends = [(iso, conf) for iso, conf, role in found if role == "end"]
        if ends and max(ends)[0] == max(found)[0]:
            return formatted(*max(ends))
        if len({iso for iso, _, _ in found}) > 1:
            return uncertain(*max(found)[:2])
        if found and found[0][2] is None:
            return uncertain(*found[0][:2])
    return NOT_FOUND


_START_LABEL = label_regex(
    "Issue Date",
    "Date of Issue",
    "Issued on",
    "DOI",
    "D.O.I",
    "Date of Testing",
    "Testing Date",
    "Test Date",
    "Valid From",
    "Effective From",
    "Start Date",
    "Commencement Date",
    "Date of Commencement",
    "Inception Date",
)


# Other dates such papers print, with their own label.
_NOT_AN_END = label_regex(
    "Registration Date",
    "Date of Registration",
    "Regn Date",
    "Regn. Date",
    "Date of Regn",
    "Date of First Registration",
    "Date of First Issue",
    "Receipt Date",
    "Proposal Date",
    "Invoice Date",
    "Application Date",
    "Bill Date",
    "Date of Inspection",
    "Inspection Date",
    "DOB",
    "D.O.B",
    "Date of Birth",
    "Birth Date",
)


def latest_date(lines: list[Line]) -> Found:
    """No label found: the latest date on the page, flagged for checking. A
    date that its own label names as the start, the issue, a birth or the
    like is not offered."""
    known = {
        iso
        for label in (_START_LABEL, _NOT_AN_END)
        for iso, _, sure in labelled_dates(lines, label)
        if sure
    }
    dates = [d for d in _dates(lines) if d[0] not in known]
    if not dates:
        return NOT_FOUND
    iso, conf, _ = max(dates)
    return uncertain(iso, conf)


def after_start(lines: list[Line], found: Found) -> Found:
    """An expiry date that is not after the date the paper was issued,
    started or tested cannot be right: flagged, whatever its label says."""
    value, conf = found
    if value is None:
        return NOT_FOUND
    starts = (iso for iso, _, sure in labelled_dates(lines, _START_LABEL) if sure)
    return uncertain(value, conf) if any(d >= value for d in starts) else found


def multi_line_after(
    lines: list[Line], pattern: re.Pattern, max_lines: int = 6
) -> Found:
    """An address: the label's rest and the following lines, up to a line
    with a 6-digit PIN code, the next label or the end."""
    pin = re.compile(r"(?<!\d)\d{6}(?!\d)")
    stop = re.compile(r"(?i)\b(VID|AADHAAR|HELP|WWW|UIDAI|1947)\b|@")
    for i, ln in enumerate(lines):
        m = pattern.search(ln.text)
        if not m:
            continue
        parts: list[str] = []
        confs: list[float] = []
        rest = ln.text[m.end() :].strip(SEPARATORS)
        if rest:
            parts.append(rest)
            confs.append(ln.confidence)
        ended = bool(pin.search(rest))
        for nxt in lines[i + 1 : i + 1 + max_lines]:
            if (
                ended
                or stop.search(nxt.text)
                or is_mostly_digits(nxt.text)
                or nxt.text.rstrip().endswith(":")  # the next label
            ):
                break
            parts.append(nxt.text.strip())
            confs.append(nxt.confidence)
            ended = bool(pin.search(nxt.text))
        if not parts:
            continue
        address = " ".join(" ".join(parts).split()).strip(" ,")
        # No check can tell a misread address: always confirmed by a person.
        return uncertain(address, min(confs))
    return NOT_FOUND


def is_mostly_digits(text: str) -> bool:
    compact = text.replace(" ", "")
    return len(compact) >= 8 and sum(c.isdigit() for c in compact) >= len(compact) - 1


# --- strict numbers -------------------------------------------------------

_AADHAAR = re.compile(r"(?<![\dA-Za-z])(\d{4})\s?(\d{4})\s?(\d{4})(?![\d])")
_VID_LINE = re.compile(r"(?i)\bVID\b|(?<!\d)\d{4}\s?\d{4}\s?\d{4}\s?\d{4}(?!\d)")


def _aadhaar_candidates(lines: list[Line]) -> tuple[dict, dict]:
    """(valid numbers, 12-digit groups failing the checks) -> confidence."""
    valid: dict[str, float] = {}
    failing: dict[str, float] = {}
    for ln in lines:
        if _VID_LINE.search(ln.text):
            continue  # the 16-digit Virtual ID is not the Aadhaar number
        for m in _AADHAAR.finditer(ln.text):
            digits = "".join(m.groups())
            number = v.clean_aadhaar(digits)
            target = valid if number else failing
            key = number or f"{digits[:4]} {digits[4:8]} {digits[8:]}"
            target[key] = max(target.get(key, 0), ln.confidence)
    return valid, failing


def qr_mismatch(lines: list[Line], qr_last4: str | None) -> bool:
    """A printed, valid Aadhaar number that is not the QR's."""
    valid, _ = _aadhaar_candidates(lines)
    return bool(qr_last4 and valid) and all(n[-4:] != qr_last4 for n in valid)


def aadhaar_number(lines: list[Line], qr_last4: str | None) -> Found:
    candidates, failing = _aadhaar_candidates(lines)
    if not candidates:
        if not failing:
            return NOT_FOUND
        # Read but failing Verhoeff (or starting with 0/1): returned so
        # staff can fix a digit, clearly flagged.
        number, conf = max(failing.items(), key=lambda kv: kv[1])
        return number, round(min(FAILED_CHECK, conf), 3)
    if qr_last4:
        matching = {n: c for n, c in candidates.items() if n[-4:] == qr_last4}
        if not matching:
            number, conf = max(candidates.items(), key=lambda kv: kv[1])
            return number, round(min(MISMATCH, conf), 3)
        candidates = matching
    if len(candidates) > 1:
        number, conf = max(candidates.items(), key=lambda kv: kv[1])
        return uncertain(number, conf)
    number, conf = next(iter(candidates.items()))
    if qr_last4 and conf >= LOW_CONFIDENCE:
        return number, QR_CONFIDENCE  # Verhoeff and the QR cross-check
    return checked(number, conf)


_TO_LETTER = str.maketrans("0125846", "OIZSBAG")
_TO_DIGIT = str.maketrans("OQDIL|ZSBG", "0001112586")
_PAN_TOKEN = re.compile(r"(?<![A-Z0-9])[A-Z0-9]{10}(?![A-Z0-9])")


def pan_number(lines: list[Line]) -> Found:
    exact: dict[str, float] = {}
    fixed: dict[str, float] = {}
    for ln in lines:
        text = ln.text.upper()
        tokens = set(_PAN_TOKEN.findall(text)) | set(
            _PAN_TOKEN.findall(text.replace(" ", ""))
        )
        for token in tokens:
            if v.clean_pan(token):
                exact[token] = max(exact.get(token, 0), ln.confidence)
                continue
            repaired = (
                token[:5].translate(_TO_LETTER)
                + token[5:9].translate(_TO_DIGIT)
                + token[9].translate(_TO_LETTER)
            )
            if v.clean_pan(repaired):
                fixed[repaired] = max(fixed.get(repaired, 0), ln.confidence)
    if len(exact) == 1:
        return formatted(*next(iter(exact.items())))
    if exact:
        return uncertain(*max(exact.items(), key=lambda kv: kv[1]))
    if fixed:
        return uncertain(*max(fixed.items(), key=lambda kv: kv[1]))
    return _failing_pan(lines)


_PAN_LABEL = label_regex(
    "Permanent Account Number Card", "Permanent Account Number", "PAN No", "PAN"
)
_PAN_CARD = re.compile(r"(?i)permanent\s*account|income\s*tax\s*dep")


def _pan_like(text: str) -> str | None:
    """Ten letters and digits printed as one number, that are no PAN."""
    for token in _PAN_TOKEN.findall(text.upper()):
        digits = sum(c.isdigit() for c in token)
        if 3 <= digits <= 8 and v.clean_registration(token) is None:
            return token
    return None


def _failing_pan(lines: list[Line]) -> Found:
    """Read but not a PAN's format (as with an Aadhaar number that fails its
    check): returned clearly flagged, so staff correct it instead of typing
    it all. Only the number at the PAN's own label, or the only such number
    on a PAN card."""
    found = after_label(lines, _PAN_LABEL, accept=lambda s: _pan_like(s) is not None)
    if found is None:
        if not any(_PAN_CARD.search(ln.text) for ln in lines):
            return NOT_FOUND
        tokens = {token: ln.confidence for ln in lines if (token := _pan_like(ln.text))}
        if len(tokens) != 1:
            return NOT_FOUND
        found = next(iter(tokens.items()))
    return _pan_like(found[0]), round(min(FAILED_CHECK, found[1]), 3)


def _token_search(
    lines: list[Line], clean: Callable[[str], str | None], label: re.Pattern | None
) -> Found:
    """A strictly formatted number: after its label first, else anywhere."""
    if label is not None:
        for i, ln in enumerate(lines):
            m = label.search(ln.text)
            if not m:
                continue
            for text, conf in [(ln.text[m.end() :], ln.confidence)] + [
                (n.text, n.confidence) for n in lines[i + 1 : i + 3]
            ]:
                value = _clean_in(text, clean)
                if value:
                    return formatted(value, conf)
    found: dict[str, float] = {}
    for ln in lines:
        value = _clean_in(ln.text, clean)
        if value:
            found[value] = max(found.get(value, 0), ln.confidence)
    if len(found) == 1:
        return formatted(*next(iter(found.items())))
    if found:
        return uncertain(*max(found.items(), key=lambda kv: kv[1]))
    return NOT_FOUND


def _clean_in(text: str, clean: Callable[[str], str | None]) -> str | None:
    """Try the whole text, then each run of 2-4 neighbouring words."""
    text = text.strip(SEPARATORS)
    value = clean(text)
    if value:
        return value
    words = re.split(r"[\s:]+", text)
    for size in (4, 3, 2, 1):
        for start in range(len(words) - size + 1):
            value = clean(" ".join(words[start : start + size]))
            if value:
                return value
    return None


_VIN = re.compile(r"^[A-HJ-NPR-Z0-9]{17}$")


def _alnum(text: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", text.upper())


# Masked values (owner decision, 14 Dec 2026: never stored or returned):
# starred text ("V****L C*****N") anywhere, and identifiers with a masking
# run ("MA3FJEB1S00XXXXX", "K12MN####").
_STARRED = re.compile(r"\*")
_MASK_RUN = re.compile(r"(?i)X{4,}|\*|#{2,}|•{2,}")
IDENTIFIER_KEYS = ("chassis_number", "engine_number")


def is_masked(key: str, value: str | None) -> bool:
    if not value:
        return False
    if _STARRED.search(value):
        return True
    return key in IDENTIFIER_KEYS and bool(_MASK_RUN.search(value))


def unmasked(found: dict[str, Found]) -> dict[str, Found]:
    """Every masked value becomes "not found"."""
    return {
        key: NOT_FOUND if is_masked(key, value) else (value, conf)
        for key, (value, conf) in found.items()
    }


MASKED_LINE = re.compile(r"\w\*|\*\w|\*{2,}")
NOT_STORED = "[not stored]"


def redact_masked(raw_text: str | None) -> str:
    """OCR text without starred (masked) values: such a line, e.g. a
    vehicle-search app's "Owner Name  V****L C*****N", becomes
    "[not stored]". Applied to every reading's stored text."""
    return "\n".join(
        NOT_STORED if MASKED_LINE.search(line) else line
        for line in (raw_text or "").split("\n")
    )


def drop_masked(values: dict, confidences: dict) -> None:
    """In place: masked values become "not found"."""
    for key, value in list(values.items()):
        if is_masked(key, value):
            values[key] = None
            if key in confidences:
                confidences[key] = None


# Words printed on certificates near these numbers, never part of one: on
# the newer RC card "Owner Serial" stands beside the chassis number.
_PRINTED_WORD = re.compile(
    r"^(?:OWNERS?|SERIAL|NAME|NUMBER|NUM|NOS?|DATE|REGN|REGD|REG|REGISTRATION|"
    r"VALIDITY|VALID|UPTO|CHASS?IS|ENGINE|MOTOR|VEHICLE|FUEL|CLASS|MODEL|MAKERS?|"
    r"ADDRESS|EMISSION|NORMS?|COLOU?R|SR|SL)$"
)
# How many boxes after its label a 17-character chassis number is looked
# for: its format is a check, other columns' labels may come in between.
VIN_LOOKAHEAD = 5
IDENTIFIER_LOOKAHEAD = 3


def _identifier(text: str, taken: frozenset[str]) -> str | None:
    """The chassis or engine number in a box: it has a digit and is no
    printed word, date or number that belongs to something else."""
    words = [
        w for w in v.DATE_PATTERN.sub(" ", text).split() if any(map(str.isalnum, w))
    ]
    words = [w for w in words if not _PRINTED_WORD.match(_alnum(w))]
    if not words:
        return None
    whole = _alnum("".join(words))
    if _VIN.match(whole) and whole not in taken:
        return whole  # printed in groups
    value = _alnum(words[0])
    if len(value) < 5 or not any(c.isdigit() for c in value):
        # Printed in groups ("G4FC DU123456"); a longer word means text.
        if any(len(w) >= 4 and w.isalpha() for w in words):
            return None
        value = whole
    if not 5 <= len(value) <= 25 or not any(c.isdigit() for c in value):
        return None
    return None if value in taken else value


def identifier_after(
    lines: list[Line],
    label: re.Pattern,
    vin: bool,
    taken: frozenset[str] = frozenset(),
) -> Found:
    """``taken``: numbers of something else (the registration number, the
    chassis number when looking for the engine's), never returned."""
    if vin:
        found = after_label(
            lines,
            label,
            accept=lambda s: (
                _VIN.match(_identifier(s, taken) or "") is not None
                and not _MASK_RUN.search(s)
            ),
            lookahead=VIN_LOOKAHEAD,
        )
        if found is not None:
            return formatted(_identifier(found[0], taken), found[1])
    found = after_label(
        lines,
        label,
        accept=lambda s: (
            _identifier(s, taken) is not None or _MASK_RUN.search(s) is not None
        ),
        lookahead=IDENTIFIER_LOOKAHEAD,
    )
    if found is None:
        if not vin:
            return NOT_FOUND
        for ln in lines:
            for word in ln.text.upper().split():
                if _MASK_RUN.search(word):
                    continue
                if (
                    _VIN.match(_alnum(word))
                    and any(c.isalpha() for c in word)
                    and _alnum(word) not in taken
                ):
                    return uncertain(_alnum(word), ln.confidence)
        return NOT_FOUND
    text, conf = found
    if _MASK_RUN.search(text):
        return NOT_FOUND  # a masked number is never offered
    # An engine number has no fixed format, nor has an older chassis
    # number: always checked by a person.
    return uncertain(_identifier(text, taken), conf)


# "CH.NOMA3FJEB1S00123456": the space after the label was lost.
_GLUED = re.compile(
    r"(?i)^(\W*(?:chass?is|ch|engine|eng|e)\.?\s*n[o0])[.:]*(?=[A-Z0-9]*\d)(?=[A-Z])"
)


def vehicle_identifier(lines: list[Line], key: str) -> Found:
    """The chassis or engine number of a vehicle document."""
    lines = [replace(ln, text=_GLUED.sub(r"\1: ", ln.text)) for ln in lines]
    taken = {registration_number(lines)[0]}
    chassis = identifier_after(lines, _CHASSIS, vin=True, taken=frozenset(taken))
    if key == "chassis_number":
        return chassis
    taken.add(chassis[0])
    return identifier_after(lines, _ENGINE, vin=False, taken=frozenset(taken))


# --- generic --------------------------------------------------------------


def _label_words(label: str, key: str) -> list[str]:
    words = {label.strip(), key.replace("_", " ")}
    return sorted((w for w in words if w), key=len, reverse=True)


def by_key_shape(key: str) -> Callable[[str], str | None] | None:
    if key in ("date_of_birth", "valid_from") or (
        key.endswith(("_date", "valid_until")) or key.startswith("date_")
    ):
        return v.clean_date
    if key == "amount" or key.endswith("_amount"):
        return v.clean_amount
    return None


def generic(lines: list[Line], key: str, label: str) -> Found:
    pattern = label_regex(*_label_words(label, key), start=True)
    shaped = by_key_shape(key)
    if shaped is not None:
        found = after_label(lines, pattern, accept=lambda s: shaped(s) is not None)
        if found is None:
            return NOT_FOUND
        return formatted(shaped(found[0]), found[1])
    found = after_label(lines, pattern)
    if found is None:
        return NOT_FOUND
    # A label match with no format to check: always for a person to check.
    return uncertain(" ".join(found[0].split()), found[1])


# --- per type -------------------------------------------------------------

DOB = label_regex("DOB", "D.O.B", "Date of Birth", "Birth Date", "Year of Birth")
_NAME = label_regex("Name", start=True)
_FATHER = label_regex(
    "Father's Name", "Fathers Name", "Father Name", "Father", start=True
)
# "Address:" or "Address" alone; not a title such as "Address proof".
_ADDRESS = re.compile(rf"(?i){LINE_START}(?:address|addr\.?)\s*(?:[:\-]|$)")
_CARE_OF = re.compile(r"(?i)^\s*[CDSWH]\s*/\s*O\b[:.\s]*")
_VALID = label_regex(
    "Valid Till",
    "Valid Upto",
    "Valid Up to",
    "Valid until",
    "Validity",
    "Valid To",
    "Expiry Date",
    "Expiry",
    "Expires",
    "Date of Expiry",
    "To midnight",
    "Upto",
)


def _name_labelled(lines: list[Line]) -> Found:
    found = after_label(
        lines,
        _NAME,
        accept=lambda s: clean_name(s) is not None,
        skip=re.compile(r"(?i)father|mother|husband|guardian|owner|s/o|d/o|w/o"),
    )
    return uncertain(clean_name(found[0]), found[1]) if found else NOT_FOUND


def _name_before(lines: list[Line], anchor: re.Pattern, count: int = 1) -> list[Found]:
    """Names printed without a label, just above an anchor line (e.g. the
    date of birth): found by position, so always flagged for checking."""
    for i, ln in enumerate(lines):
        if anchor.search(ln.text):
            names = [
                (clean_name(p.text), p.confidence)
                for p in lines[max(0, i - 4) : i]
                if clean_name(p.text)
            ]
            picked = names[-count:]
            return [uncertain(n, c) for n, c in picked]
    return []


def strip_care_of(address: str | None) -> str | None:
    """'D/O Ramesh Verma, 12, 2nd Cross, ...' -> '12, 2nd Cross, ...'
    (the same rule as the Secure QR, which keeps care-of apart)."""
    if address is None:
        return None
    m = _CARE_OF.match(address)
    if not m:
        return address
    # Only the care-of person's name goes: the words after the marker, up
    # to a comma or the first word with a digit, whichever comes first.
    rest = address[m.end() :]
    words = re.split(r"(\s+)", rest)
    kept_from = len(words)
    for i, word in enumerate(words):
        stop = next((j for j, c in enumerate(word) if c.isdigit() or c == ","), None)
        if stop is None:
            continue
        if word[stop] == ",":
            # "Verma," / "Verma,12" -> the name ends here: keep what follows.
            words[i] = word[stop + 1 :]
        kept_from = i
        break
    return "".join(words[kept_from:]).strip(" ,") or None


_GENDER_WORDS = (
    # Order matters: "FEMALE" contains "MALE".
    (re.compile(r"(?i)\bFEMALE\b|महिला"), "female"),
    (re.compile(r"(?i)\bMALE\b|पुरुष"), "male"),
    (re.compile(r"(?i)\bTRANSGENDER\b"), "other"),
)
_QR_GENDERS = {"M": "male", "F": "female", "T": "other"}


def normalize_gender(value: str | None) -> str | None:
    """'M', 'Male', 'FEMALE', 'T' -> 'male' / 'female' / 'other'; else None."""
    text = (value or "").strip().upper()
    if not text:
        return None
    if text in _QR_GENDERS:
        return _QR_GENDERS[text]
    for pattern, gender in _GENDER_WORDS:
        if pattern.search(text):
            return gender
    if text == "OTHER":
        return "other"
    return None


def gender_in(lines: list[Line]) -> Found:
    """The printed gender word (no label on Aadhaar fronts). No check can
    catch a misread, so it is always flagged."""
    for ln in lines:
        for pattern, gender in _GENDER_WORDS:
            if pattern.search(ln.text):
                return uncertain(gender, ln.confidence)
    return NOT_FOUND


def read_aadhaar(lines, specs, qr) -> dict[str, Found]:
    out: dict[str, Found] = {}
    # A QR whose last 4 digits are not the printed number's may belong to
    # someone else (two cards on one page): its values are flagged too.
    qr_conf = QR_CONFIDENCE
    if qr and qr_mismatch(lines, qr.aadhaar_last4):
        qr_conf = MISMATCH
    for key, label in specs:
        if key == "aadhaar_number":
            out[key] = aadhaar_number(lines, qr.aadhaar_last4 if qr else None)
        elif key == "name":
            if qr and qr.name:
                out[key] = (qr.name, qr_conf)
                continue
            found = _name_labelled(lines)
            if found == NOT_FOUND:
                # Aadhaar fronts print the name on the line above the DOB
                # with no label: found by position, so flagged.
                before = _name_before(lines, DOB)
                found = before[-1] if before else NOT_FOUND
            out[key] = found
        elif key == "date_of_birth":
            if qr and qr.date_of_birth:
                out[key] = (qr.date_of_birth, qr_conf)
            else:
                out[key] = date_after(lines, DOB)
        elif key == "gender":
            qr_gender = normalize_gender(qr.gender) if qr else None
            out[key] = (qr_gender, qr_conf) if qr_gender else gender_in(lines)
        elif key == "address":
            if qr and qr.address:
                out[key] = (qr.address, qr_conf)
            else:
                address, conf = multi_line_after(lines, _ADDRESS)
                address = strip_care_of(address)
                out[key] = (address, conf) if address else NOT_FOUND
        else:
            out[key] = generic(lines, key, label)
    return out


def read_pan(lines, specs, qr) -> dict[str, Found]:
    out: dict[str, Found] = {}
    name = _name_labelled(lines)
    father: Found = NOT_FOUND
    found = after_label(lines, _FATHER, accept=lambda s: clean_name(s) is not None)
    if found:
        father = uncertain(clean_name(found[0]), found[1])
    if name == NOT_FOUND or father == NOT_FOUND:
        # Older PAN cards: name, father's name, date of birth; no labels.
        before = _name_before(lines, v.DATE_PATTERN, count=2)
        if len(before) == 2:
            name = name if name != NOT_FOUND else before[0]
            father = father if father != NOT_FOUND else before[1]
    for key, label in specs:
        if key == "pan_number":
            out[key] = pan_number(lines)
        elif key == "name":
            out[key] = name
        elif key == "father_name":
            out[key] = father
        elif key == "date_of_birth":
            found = date_after(lines, DOB)
            if found == NOT_FOUND:
                dates = _dates(lines)
                found = uncertain(dates[0][0], dates[0][1]) if dates else NOT_FOUND
            out[key] = found
        else:
            out[key] = generic(lines, key, label)
    return out


_DL_NO = label_regex(
    "DL No",
    "D.L. No",
    "DL Number",
    "Licence No",
    "License No",
    "Licence Number",
    "License Number",
)


# A licence prints the validity for private vehicles (NT) and, for a driver
# of transport vehicles, a shorter one (TR) beside it.
_KIND = r"\s*[(\[-]?\s*(?:{})(?![A-Za-z])\s*[)\]]?"
_NT, _TR = _KIND.format(r"NT|non[\s-]*transport"), _KIND.format(r"TR|transport")
_VALID_NT = re.compile(rf"{_VALID.pattern}{_NT}")
_VALID_TR = re.compile(rf"{_VALID.pattern}{_TR}")
_VALID_PLAIN = re.compile(rf"{_VALID.pattern}(?!{_TR})")
_DATE_TR = re.compile(rf"(?i)(?:{v.DATE_PATTERN.pattern}){_TR}")


def licence_valid_until(lines: list[Line]) -> Found:
    """The validity for private vehicles; without that mark, the one that is
    not the transport validity (flagged when two differ); else that one."""
    private = [
        replace(ln, text=_DATE_TR.sub(" ", ln.text))
        for ln in lines
        if not (_VALID_TR.search(ln.text) and _dates_in(ln.text))
    ]
    found = date_after(private, _VALID_NT, latest=True)
    if found == NOT_FOUND:
        dates = list(labelled_dates(private, _VALID_PLAIN, end=True))
        if dates:
            iso, conf, sure = max(dates)
            sure = sure and len({d[0] for d in dates}) == 1
            found = formatted(iso, conf) if sure else uncertain(iso, conf)
    if found == NOT_FOUND:
        found = date_after(lines, _VALID, latest=True)
    return after_start(lines, found) if found != NOT_FOUND else latest_date(lines)


def read_dl(lines, specs, qr) -> dict[str, Found]:
    out: dict[str, Found] = {}
    for key, label in specs:
        if key == "licence_number":
            out[key] = _token_search(lines, v.clean_licence, _DL_NO)
        elif key == "name":
            out[key] = _name_labelled(lines)
        elif key == "valid_until":
            out[key] = licence_valid_until(lines)
        elif key == "date_of_birth":
            out[key] = date_after(lines, DOB)
        else:
            out[key] = generic(lines, key, label)
    return out


_REGN = label_regex(
    "Regn No",
    "Regn. No",
    "Reg No",
    "Registration No",
    "Registration Number",
    "Regn Number",
    "Registration Mark",
    "Vehicle No",
)
_CHASSIS = label_regex(
    "Chassis No",
    "Chassis Number",
    "Chassis",
    "Chasis",
    # Goa's older card: "CH. NO." and "E. NO.".
    "Ch No",
    "Ch. No",
    "VIN",
)
_ENGINE = label_regex(
    # One label on the newer card: "Engine / Motor Number".
    "Engine / Motor Number",
    "Engine / Motor No",
    "Engine No",
    "Engine Number",
    "Engine",
    "Motor No",
    "Motor Number",
    "Eng No",
    "Eng. No",
    "E No",
    "E. No",
)
_CLASSES = (
    label_regex("Vehicle Class", "Class of Vehicle", "Veh Class", "Veh. Class"),
    label_regex("Class", start=True),
    label_regex("Body Type"),
)
_FUEL = label_regex("Fuel Type", "Fuel Used", "Type of Fuel", "Fuel")
_REG_DATE = label_regex(
    "Date of Registration",
    "Registration Date",
    "Regn Date",
    "Regn. Date",
    "Reg Date",
    "Date of Regn",
    "Reg. Date",
)
_REGN_VALIDITY = label_regex("Regn Validity", "Regn. Validity", "Reg. Validity")
_FUEL_WORDS = re.compile(
    r"(?i)\b(PETROL/CNG|PETROL/LPG|PETROL/HYBRID|DIESEL/HYBRID|PETROL|DIESEL|"
    r"CNG|LPG|LNG|ELECTRIC\(BOV\)|ELECTRIC|EV|HYBRID|BATTERY|ETHANOL|HYDROGEN)"
    r"(?![A-Za-z])"
)


def vehicle_class(lines: list[Line]) -> Found:
    for label in _CLASSES:
        found = after_label(lines, label)
        if found:
            return uncertain(*found)
    return NOT_FOUND


def registration_number(lines: list[Line]) -> Found:
    return _token_search(lines, v.clean_registration, _REGN)


def _rc_date_columns(lines: list[Line]) -> tuple[Found, Found] | None:
    """The newer card's heading row: "Date of Regn." and "Regn. Validity"
    side by side, their dates in the row below. The registration date is
    the earlier of the two and the validity the later; a date alone is the
    registration date (a transport vehicle's validity says "As per
    Fitness"). None: the card is not laid out like this."""

    def heading(pattern: re.Pattern) -> int | None:
        return next(
            (
                i
                for i, ln in enumerate(lines)
                if pattern.search(ln.text) and not v.DATE_PATTERN.search(ln.text)
            ),
            None,
        )

    first, second = heading(_REG_DATE), heading(_REGN_VALIDITY)
    if first is None or second is None or not 0 < abs(second - first) <= 2:
        return None
    below = max(first, second) + 1
    found = _dates(lines[below : below + 4])[:2]
    if not found:
        return None
    dates = sorted((iso, conf) for iso, conf, _ in found)
    if len(dates) == 1:
        return uncertain(*dates[0]), NOT_FOUND
    if dates[0][0] == dates[1][0]:
        return uncertain(*dates[0]), NOT_FOUND
    return formatted(*dates[0]), formatted(*dates[1])


def read_rc(lines, specs, qr) -> dict[str, Found]:
    from app.services.integration import person_reader

    columns = _rc_date_columns(lines)
    out: dict[str, Found] = {}
    for key, label in specs:
        if key == "registration_number":
            out[key] = registration_number(lines)
        elif key == "owner_name":
            out[key] = person_reader.name(lines, "RC")
        elif key in IDENTIFIER_KEYS:
            out[key] = vehicle_identifier(lines, key)
        elif key == "vehicle_class":
            out[key] = vehicle_class(lines)
        elif key == "fuel_type":
            # A fuel word after the label; never checked, so always flagged.
            found = after_label(
                lines, _FUEL, accept=lambda s: _FUEL_WORDS.search(s) is not None
            )
            out[key] = (
                uncertain(_FUEL_WORDS.search(found[0]).group(0).upper(), found[1])
                if found
                else NOT_FOUND
            )
        elif key == "registration_date":
            out[key] = columns[0] if columns else date_after(lines, _REG_DATE)
        elif key in ("valid_until", "fitness_valid_until", "registration_valid_until"):
            if columns:
                out[key] = columns[1]
                continue
            found = date_after(lines, _VALID, latest=True)
            out[key] = found if found != NOT_FOUND else generic(lines, key, label)
        else:
            out[key] = generic(lines, key, label)
    return out


_POLICY = label_regex(
    "Policy No", "Policy Number", "Policy", "Certificate No", "Cover Note No"
)


def read_insurance(lines, specs, qr) -> dict[str, Found]:
    out: dict[str, Found] = {}
    for key, label in specs:
        if key == "policy_number":
            found = after_label(
                lines,
                _POLICY,
                accept=lambda s: any(
                    len(_alnum(w)) >= 6 and any(c.isdigit() for c in w)
                    for w in s.split()
                ),
            )
            if found:
                word = next(
                    w
                    for w in found[0].split()
                    if len(_alnum(w)) >= 6 and any(c.isdigit() for c in w)
                )
                out[key] = uncertain(word.strip(SEPARATORS + ","), found[1])
            else:
                out[key] = NOT_FOUND
        elif key in ("valid_until", "insurance_valid_until"):
            out[key] = insurance_valid_until(lines)
        else:
            # The vehicle's numbers by their own labels and formats.
            out[key] = _vehicle_common(lines, key, label)
    return out


_PREVIOUS = re.compile(r"(?i)\b(previous|prev|old|last|expired|earlier)\b")
_STRICT_VALID = label_regex(
    "Valid Till",
    "Valid Upto",
    "Valid Up to",
    "Valid until",
    "Valid To",
    "To midnight",
    "Policy End Date",
    "Policy Expiry Date",
    "Insurance Expiry Date",
    "End Date",
)


def insurance_valid_until(lines: list[Line]) -> Found:
    """A policy's end date: the end of its printed period ("Period of
    Insurance 02/01/2026 To 01/01/2027", over several lines too), else
    after a "valid till" label, else after a bare "Expiry" label or the
    latest date (flagged). Dates of the previous policy are never taken."""

    def previous(ln: Line) -> bool:
        left = left_of(lines, ln) if ln.x1 > ln.x0 else None
        return bool(
            _PREVIOUS.search(ln.text)
            or left is not None
            and _PREVIOUS.search(left.text)
            and _dates_in(ln.text)
        )

    current = [ln for ln in lines if not previous(ln)]
    found = period_end(current)
    if found == NOT_FOUND:
        found = date_after(current, _STRICT_VALID, latest=True)
    if found == NOT_FOUND:
        found = uncertain(*date_after(current, _VALID, latest=True))
    if found == NOT_FOUND:
        found = latest_date(current)
    return after_start(current, found)


def read_puc(lines, specs, qr) -> dict[str, Found]:
    out: dict[str, Found] = {}
    for key, label in specs:
        if key in ("valid_until", "pucc_valid_until"):
            out[key] = _valid_until(lines)
        elif key == "registration_number":
            out[key] = registration_number(lines)
        else:
            out[key] = generic(lines, key, label)
    return out


def read_address_proof(lines, specs, qr) -> dict[str, Found]:
    """A bill, ration card, voter ID, passbook or certificate: the same
    name and address as the new-customer form reads from it."""
    from app.services.integration import person_reader

    out: dict[str, Found] = {}
    for key, label in specs:
        if key == "name":
            out[key] = person_reader.name(lines)
        elif key == "address":
            out[key] = person_reader.address(lines)
        else:
            out[key] = generic(lines, key, label)
    return out


_CONSUMER = label_regex(
    "Consumer No",
    "Consumer Number",
    "Consumer ID",
    "Account No",
    "Account Number",
    "CA No",
    "K No",
    "Service No",
    "Service Connection No",
    "Customer ID",
    "Customer No",
)
_AMOUNT = label_regex(
    "Amount Payable",
    "Net Amount Payable",
    "Total Amount Payable",
    "Net Payable",
    "Amount Due",
    "Total Amount",
    "Bill Amount",
    "Net Amount",
    "Total Due",
    "Payable",
)


def read_bill(lines, specs, qr) -> dict[str, Found]:
    out: dict[str, Found] = {}
    for key, label in specs:
        if key == "consumer_number":
            found = after_label(
                lines,
                _CONSUMER,
                accept=lambda s: any(
                    sum(c.isdigit() for c in w) >= 4 for w in s.split()
                ),
            )
            if found:
                word = next(
                    w for w in found[0].split() if sum(c.isdigit() for c in w) >= 4
                )
                out[key] = uncertain(word.strip(SEPARATORS + ","), found[1])
            else:
                out[key] = NOT_FOUND
        elif key == "amount":
            found = after_label(
                lines, _AMOUNT, accept=lambda s: v.clean_amount(s) is not None
            )
            out[key] = (
                formatted(v.clean_amount(found[0]), found[1]) if found else NOT_FOUND
            )
        else:
            out[key] = generic(lines, key, label)
    return out


def read_generic(lines, specs, qr) -> dict[str, Found]:
    """Unknown types: well-known keys keep their strict readers."""
    out: dict[str, Found] = {}
    for key, label in specs:
        if key == "aadhaar_number":
            out[key] = aadhaar_number(lines, None)
        elif key == "pan_number":
            out[key] = pan_number(lines)
        elif key == "registration_number":
            out[key] = registration_number(lines)
        elif key == "licence_number":
            out[key] = _token_search(lines, v.clean_licence, _DL_NO)
        else:
            out[key] = generic(lines, key, label)
    return out


# --- any document: contact details and the person's fields ---------------

# An Indian mobile number: 10 digits starting 6-9, optionally after +91 /
# 0091 / 91 or a leading 0, digits grouped by single spaces or dashes.
_MOBILE = re.compile(
    r"(?<![\dA-Za-z+])(?:(?:\+|00)?91[\s-]?|0)?([6-9](?:[\s-]?\d){9})(?![\s-]?\d)"
)
_MOBILE_LABEL = label_regex(
    "Mobile No",
    "Mobile Number",
    "Mobile",
    "Mob No",
    "Mob",
    "Phone No",
    "Phone Number",
    "Phone",
    "Ph No",
    "Ph",
    "Contact No",
    "Contact Number",
    "Contact",
    "Cell",
    "Tel",
)
# Lines whose numbers are never a mobile number: identity, account, policy
# and vehicle numbers, bank codes.
_NOT_MOBILE = re.compile(
    r"(?i)aadh?aa?r|\bVID\b|\bUID\b|enrol|account|\bA/?C\b|IFSC|MICR|CIF|"
    r"policy|chassis|engine|consumer|\bK\s*No\b|meter|receipt|invoice|"
    r"\bbill\s*no|\bref|transaction|\bTXN|\bPAN\b|licen[cs]e|\bDL\b|EPIC|"
    r"passport|ration|card\s*no|serial|\bfax\b|\btoll\s*free|helpline|1947"
)
_EMAIL = re.compile(
    r"(?<![A-Za-z0-9._%+-])[A-Za-z0-9][A-Za-z0-9._%+-]{0,63}@"
    r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?"
    r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*\.[A-Za-z]{2,24}"
    r"(?![A-Za-z0-9-])"
)
_EMAIL_LABEL = label_regex("E-mail ID", "Email ID", "E-mail", "Email", "Mail ID")
# Addresses printed by the issuer (help desks), never the person's.
_ISSUER_EMAIL = re.compile(
    r"(?i)@(?:[a-z0-9-]+\.)*(?:gov\.in|nic\.in|uidai)|"
    r"^(?:customer|cust|client)?[._-]?(?:support|care|help|helpdesk|info|"
    r"service|services|contact|claims?|grievances?|enquiry|noreply|no-reply)"
    r"[a-z._-]*@"
)


# The person's own mobile: only these labels keep the engine's confidence
# ("Contact" and "Tel" numbers are often a centre's or an office's).
_OWN_MOBILE_LABEL = label_regex(
    "Mobile No",
    "Mobile Number",
    "Mobile",
    "Mob No",
    "Mob",
    "Cell",
    "Phone No",
    "Phone Number",
    "Phone",
    "Ph No",
    "Ph",
)
# The centre's, issuer's or a branch's own details: a number there (or
# just below) is not the customer's, so it is never confident.
_CENTRE = re.compile(
    r"(?i)\bCSC\b|common\s*service|centre|center|kendra|\bbranch\b|office|"
    r"customer\s*care|help\s*desk|\bissuer\b|issued\s*by|\bseva\b|services\b|"
    r"enterprises|\bstore\b|\bshop\b"
)
CENTRE_REACH = 2  # lines below a centre line that still belong to it
# Landline shapes once the 0/+91 prefix is gone: an STD code of 2-4
# digits (3-5 with its 0) and the subscriber number.
_LANDLINE_GROUPS = ((2, 8), (3, 7), (4, 6))


def _mobile_in(text: str) -> str | None:
    """The 10 digits of the mobile number in ``text``, if it has one. A
    landline with an STD code ("080 2345 6789", "0821-2345678") is never
    taken for one: a leading 0 followed by a group of 2-4 digits and a
    separator is an STD code, and so is a 2-4 digit group followed by the
    rest of the number in one group."""
    for m in _MOBILE.finditer(text):
        core = m.group(1)
        groups = re.split(r"[\s-]", core)
        sizes = tuple(len(g) for g in groups)
        prefix = text[m.start() : m.start(1)]
        if sizes[0] < 3 or any(n < 2 for n in sizes):
            continue
        if prefix == "0" and len(groups) > 1 and sizes[0] <= 4:
            continue
        if sizes in _LANDLINE_GROUPS:
            continue
        return re.sub(r"\D", "", core)
    return None


def mobile_number(lines: list[Line]) -> Found:
    """An Indian mobile number: after a label first, else anywhere on a
    line that is not about another kind of number. Only a single number
    after a Mobile/Phone label, away from the centre's or issuer's own
    details, keeps the engine's confidence (its format was checked);
    anything else (Contact/Tel labels, numbers near the centre's
    details, unlabelled numbers, several numbers) is flagged."""
    own: dict[str, float] = {}
    labelled: dict[str, float] = {}
    loose: dict[str, float] = {}
    centre_until = -1
    for i, ln in enumerate(lines):
        if _CENTRE.search(ln.text):
            centre_until = i + CENTRE_REACH
        near_centre = i <= centre_until
        m = _MOBILE_LABEL.search(ln.text)
        if m:
            number, conf = _mobile_in(ln.text[m.end() :]), ln.confidence
            if (
                number is None
                and i + 1 < len(lines)
                and not _NOT_MOBILE.search(lines[i + 1].text)
            ):
                number, conf = _mobile_in(lines[i + 1].text), lines[i + 1].confidence
            if number:
                target = (
                    own
                    if _OWN_MOBILE_LABEL.search(ln.text) and not near_centre
                    else labelled
                )
                target[number] = max(target.get(number, 0), conf)
                continue
        if _NOT_MOBILE.search(ln.text):
            continue
        number = _mobile_in(ln.text)
        if number:
            loose[number] = max(loose.get(number, 0), ln.confidence)
    if len(own) == 1 and not (set(labelled) | set(loose)) - set(own):
        return formatted(*next(iter(own.items())))
    found = own or labelled or loose
    if not found:
        return NOT_FOUND
    return uncertain(*max(found.items(), key=lambda kv: kv[1]))


def email_address(lines: list[Line]) -> Found:
    """An e-mail address (lower case). Issuer help-desk addresses (e.g.
    on Aadhaar cards) are skipped. Labelled and alone: the engine's
    confidence; otherwise flagged."""
    labelled: dict[str, float] = {}
    loose: dict[str, float] = {}
    for ln in lines:
        for m in _EMAIL.finditer(ln.text):
            email = m.group(0).lower()
            if _ISSUER_EMAIL.search(email):
                continue
            target = labelled if _EMAIL_LABEL.search(ln.text) else loose
            target[email] = max(target.get(email, 0), ln.confidence)
    if len(labelled) == 1 and not loose:
        return formatted(*next(iter(labelled.items())))
    found = labelled or loose
    if not found:
        return NOT_FOUND
    return uncertain(*max(found.items(), key=lambda kv: kv[1]))


def person_field(lines: list[Line], key: str, kind: str | None = None) -> Found:
    """The new-customer form's fields from any document (``kind``: what it
    is, when known): the name and address of the person it belongs to
    (``person_reader``), the date of birth after DOB / Date of Birth / Year
    of Birth, a gender word, a mobile number and an e-mail address. Nothing
    is guessed: a value without its label (other than gender, mobile and
    e-mail, which are recognised by their form) is not found.

    A vehicle's papers carry other people's details too (nominee, agent,
    insurer): no date of birth or gender is taken from them, and a mobile
    number or e-mail address only from a label of its own."""
    from app.services.integration import person_reader

    if key == "name":
        return person_reader.name(lines, kind)
    if key == "address":
        return person_reader.address(lines, kind)
    vehicle = kind in person_reader.VEHICLE_PAPERS
    if key == "date_of_birth":
        return NOT_FOUND if vehicle else person_reader.date_of_birth(lines)
    if key == "gender":
        return NOT_FOUND if vehicle else person_reader.gender(lines)
    if key == "mobile":
        return _owners(lines, _OWN_MOBILE_LABEL, mobile_number, vehicle)
    if key == "email":
        return _owners(lines, _EMAIL_LABEL, email_address, vehicle)
    return NOT_FOUND


def _owners(lines, label: re.Pattern, read, vehicle: bool) -> Found:
    if not vehicle:
        return read(lines)
    from app.services.integration import person_reader

    own = person_reader.own_lines(lines)
    return (
        uncertain(*read(own)) if any(label.search(x.text) for x in own) else NOT_FOUND
    )


# --- more vehicle documents -----------------------------------------------

_PERMIT_VALID = label_regex(
    "Permit Valid Upto",
    "Permit Valid Up to",
    "Permit Valid Till",
    "Validity of Permit",
    "Permit Validity",
)
_FITNESS_VALID = label_regex(
    "Fitness Valid Upto",
    "Fitness Valid Up to",
    "Fitness Valid Till",
    "Fit Upto",
    "Certificate Valid Upto",
    "Certificate Valid Till",
    "Valid Upto",
    "Valid Till",
)
_TAX_VALID = label_regex(
    "Tax Paid Upto",
    "Tax Paid Up to",
    "Tax Valid Upto",
    "Tax Valid Up to",
    "Tax Upto",
    "Tax Up to",
    "Tax Valid Till",
    "Paid Upto",
    "Paid Up to",
)


def _valid_until(lines: list[Line], *labels: re.Pattern) -> Found:
    """The validity date after the first label found, else after a
    general "Valid Upto"-style label, else the end of a printed period,
    else the latest date (flagged)."""
    for label in (*labels, _VALID):
        found = date_after(lines, label, latest=True)
        if found != NOT_FOUND:
            return after_start(lines, found)
    found = period_end(lines)
    return after_start(lines, found) if found != NOT_FOUND else latest_date(lines)


def _vehicle_common(lines: list[Line], key: str, label: str) -> Found:
    if key == "registration_number":
        return registration_number(lines)
    if key in IDENTIFIER_KEYS:
        return vehicle_identifier(lines, key)
    return generic(lines, key, label)


def read_permit(lines, specs, qr) -> dict[str, Found]:
    """A permit: its validity is the permit's (a national permit's when
    the document says so)."""
    national = any(re.search(r"(?i)national\s*permit", ln.text) for ln in lines)
    out: dict[str, Found] = {}
    for key, label in specs:
        if key in ("valid_until", "permit_valid_until"):
            out[key] = (
                NOT_FOUND
                if national and key == "permit_valid_until"
                else _valid_until(lines, _PERMIT_VALID)
            )
        elif key == "national_permit_valid_until":
            out[key] = _valid_until(lines, _PERMIT_VALID) if national else NOT_FOUND
        else:
            out[key] = _vehicle_common(lines, key, label)
    return out


def read_fitness(lines, specs, qr) -> dict[str, Found]:
    out: dict[str, Found] = {}
    for key, label in specs:
        if key in ("valid_until", "fitness_valid_until"):
            out[key] = _valid_until(lines, _FITNESS_VALID)
        elif key == "vehicle_class":
            out[key] = vehicle_class(lines)
        else:
            out[key] = _vehicle_common(lines, key, label)
    return out


def read_tax(lines, specs, qr) -> dict[str, Found]:
    out: dict[str, Found] = {}
    for key, label in specs:
        if key in ("valid_until", "tax_valid_until"):
            out[key] = _valid_until(lines, _TAX_VALID)
        else:
            out[key] = _vehicle_common(lines, key, label)
    return out


READERS = {
    "AADHAAR": read_aadhaar,
    "PAN": read_pan,
    "RC": read_rc,
    "DRIVING_LICENCE": read_dl,
    "INSURANCE_POLICY": read_insurance,
    "PUC": read_puc,
    "ADDRESS_PROOF": read_address_proof,
    "BILL": read_bill,
}
# Readers only for vehicle documents named as such: a catalogue type with
# that vehicle role, or a form read that recognised the document (owner
# decision, 14 Dec 2026: never chosen by a type's code name, so e.g. a
# property-tax receipt is not read as a vehicle tax receipt).
VEHICLE_READERS = {
    "PERMIT": read_permit,
    "FITNESS": read_fitness,
    "TAX": read_tax,
}
VEHICLE_ROLE_PREFIX = "VEHICLE_ROLE:"


def vehicle_code(kind: str | None) -> str | None:
    """The type code that reaches a vehicle-only reader."""
    return f"{VEHICLE_ROLE_PREFIX}{kind}" if kind in VEHICLE_READERS else kind


# The vehicle status screenshot's code (``ocr_handler.type_code`` gives it
# for any document type with that vehicle role).
VEHICLE_STATUS = "VEHICLE_STATUS_SCREENSHOT"

# Document type codes are set by the owner in the catalogue; these common
# spellings are read as the trial codes above.
ALIASES = {
    "AADHAAR": (
        "AADHAR",
        "AADHAAR_CARD",
        "AADHAR_CARD",
        "E_AADHAAR",
        "EAADHAAR",
        "UIDAI",
        "UID",
    ),
    "PAN": ("PAN_CARD", "PANCARD", "E_PAN", "EPAN"),
    "RC": (
        "RC_BOOK",
        "RC_CARD",
        "RC_SMART_CARD",
        "VEHICLE_RC",
        "REGISTRATION_CERTIFICATE",
        "VEHICLE_REGISTRATION",
    ),
    "DRIVING_LICENCE": (
        "DL",
        "DRIVING_LICENSE",
        "DRIVING_LICENCE_CARD",
        "DRIVING_LICENSE_CARD",
        "DRIVINGLICENCE",
        "DRIVINGLICENSE",
        "LICENCE",
        "LICENSE",
    ),
    "INSURANCE_POLICY": (
        "INSURANCE",
        "VEHICLE_INSURANCE",
        "MOTOR_INSURANCE",
        "INSURANCE_CERTIFICATE",
        "POLICY",
    ),
    "PUC": ("PUCC", "PUC_CERTIFICATE", "POLLUTION_CERTIFICATE", "POLLUTION"),
    "ADDRESS_PROOF": ("ADDRESS", "PROOF_OF_ADDRESS", "POA", "RESIDENCE_PROOF"),
    "BILL": ("ELECTRICITY_BILL", "UTILITY_BILL", "WATER_BILL", "GAS_BILL"),
}
_CANONICAL = {code: code for code in READERS} | {
    alias: code for code, aliases in ALIASES.items() for alias in aliases
}


def canonical_type(type_code: str | None) -> str | None:
    """'aadhar-card' -> 'AADHAAR'; unknown codes come back normalised."""
    if not type_code:
        return None
    key = re.sub(r"[\s\-.]+", "_", type_code.strip().upper())
    return _CANONICAL.get(key, key)


def read_fields(
    type_code: str | None,
    lines: list[Line],
    specs: list[tuple[str, str]],
    qr=None,
) -> dict[str, Found]:
    """``specs``: (key, label) pairs. ``lines`` must be in reading order."""
    if type_code and type_code.startswith(VEHICLE_ROLE_PREFIX):
        kind = type_code[len(VEHICLE_ROLE_PREFIX) :]
        reader = VEHICLE_READERS.get(kind) or READERS.get(kind, read_generic)
        found = reader(lines, specs, qr)
        return unmasked({key: found.get(key, NOT_FOUND) for key, _ in specs})
    code = canonical_type(type_code) or ""
    if code == VEHICLE_STATUS:
        # A layout reader of its own (label left, value right).
        from app.services.integration.vehicle_status_reader import (
            read_vehicle_status as reader,
        )
    else:
        reader = READERS.get(code, read_generic)
    found = reader(lines, specs, qr)
    return unmasked({key: found.get(key, NOT_FOUND) for key, _ in specs})
