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
from dataclasses import dataclass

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


# --- label helpers --------------------------------------------------------

_SEPARATORS = " :;-.|/"


# The start of a line, allowing a short prefix before a label: up to 12
# non-letters ("- Name", "/ Name"), or the residue of a dropped script
# ending in "/" ("xx / Address:" from "पता / Address:"). A label inside a
# longer title ("Address proof (electricity bill)") still does not match.
LINE_START = r"^(?:[^A-Za-z0-9]{0,12}|[^/]{0,12}/\s*)"


def _label_regex(*labels: str, start: bool = False) -> re.Pattern:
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
        rest = ln.text[m.end() :].strip(_SEPARATORS)
        if rest and accept(rest):
            return rest, ln.confidence
        for nxt in lines[i + 1 : i + 1 + lookahead]:
            text = nxt.text.strip(_SEPARATORS)
            if text and accept(text):
                return text, nxt.confidence
    return None


_NAME_STOP = re.compile(
    r"(?i)GOVT|GOVERNMENT|INDIA|INCOME|TAX|DEPARTMENT|AADHAAR|AADHAR|UNIQUE|"
    r"AUTHORITY|IDENTIFICATION|PERMANENT|ACCOUNT|NUMBER|CARD|SIGNATURE|"
    r"\bMALE\b|\bFEMALE\b|DOB|BIRTH|ADDRESS|LICENCE|LICENSE|UNION|STATE|"
    r"\bVID\b|ISSUE|DOWNLOAD|ENROL|FATHER|NAME"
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
    name = " ".join(text.replace("_", " ").split()).strip(_SEPARATORS + ",")
    return name if looks_like_name(name) else None


def _dates(lines: list[Line]) -> list[tuple[str, float, int]]:
    found = []
    for i, ln in enumerate(lines):
        for m in v.DATE_PATTERN.finditer(ln.text):
            iso = v.clean_date(m.group(0))
            if iso:
                found.append((iso, ln.confidence, i))
    return found


def date_after(lines: list[Line], pattern: re.Pattern, latest: bool = False) -> Found:
    """A date on the label's line or the next one or two lines."""
    for i, ln in enumerate(lines):
        if not pattern.search(ln.text):
            continue
        rest = ln.text[pattern.search(ln.text).end() :]
        candidates = [
            (v.clean_date(m.group(0)), ln.confidence)
            for m in v.DATE_PATTERN.finditer(rest)
        ]
        if not candidates:
            for nxt in lines[i + 1 : i + 3]:
                candidates = [
                    (v.clean_date(m.group(0)), nxt.confidence)
                    for m in v.DATE_PATTERN.finditer(nxt.text)
                ]
                if candidates:
                    break
        candidates = [c for c in candidates if c[0]]
        if candidates:
            iso, conf = max(candidates) if latest else candidates[0]
            return formatted(iso, conf)
    return NOT_FOUND


def latest_date(lines: list[Line]) -> Found:
    """No label found: the latest date on the page, flagged for checking."""
    dates = _dates(lines)
    if not dates:
        return NOT_FOUND
    iso, conf, _ = max(dates)
    return uncertain(iso, conf)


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
        rest = ln.text[m.end() :].strip(_SEPARATORS)
        if rest:
            parts.append(rest)
            confs.append(ln.confidence)
        ended = bool(pin.search(rest))
        for nxt in lines[i + 1 : i + 1 + max_lines]:
            if (
                ended
                or stop.search(nxt.text)
                or _is_mostly_digits(nxt.text)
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


def _is_mostly_digits(text: str) -> bool:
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
    return NOT_FOUND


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
    text = text.strip(_SEPARATORS)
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


def identifier_after(lines: list[Line], label: re.Pattern, vin: bool) -> Found:
    found = after_label(
        lines,
        label,
        accept=lambda s: (
            5 <= len(_alnum(s.split()[0] if s.split() else "")) <= 25
            or 5 <= len(_alnum(s)) <= 25
        ),
    )
    if found is None:
        if not vin:
            return NOT_FOUND
        for ln in lines:
            for word in ln.text.upper().split():
                if _MASK_RUN.search(word):
                    continue
                if _VIN.match(_alnum(word)) and any(c.isalpha() for c in word):
                    return uncertain(_alnum(word), ln.confidence)
        return NOT_FOUND
    text, conf = found
    if _MASK_RUN.search(text.split()[0] if text.split() else text):
        return NOT_FOUND  # a masked number is never offered
    words = text.split()
    value = _alnum(words[0]) if words and len(_alnum(words[0])) >= 5 else _alnum(text)
    if not 5 <= len(value) <= 25 or not any(c.isdigit() for c in value):
        return uncertain(value or None, conf)
    if vin:
        return formatted(value, conf) if _VIN.match(value) else uncertain(value, conf)
    # An engine number has no fixed format: always checked by a person.
    return uncertain(value, conf)


# --- generic --------------------------------------------------------------


def _label_words(label: str, key: str) -> list[str]:
    words = {label.strip(), key.replace("_", " ")}
    return sorted((w for w in words if w), key=len, reverse=True)


def by_key_shape(key: str) -> Callable[[str], str | None] | None:
    if key in ("date_of_birth", "valid_until", "valid_from", "expiry_date") or (
        key.endswith("_date") or key.startswith("date_")
    ):
        return v.clean_date
    if key == "amount" or key.endswith("_amount"):
        return v.clean_amount
    return None


def generic(lines: list[Line], key: str, label: str) -> Found:
    pattern = _label_regex(*_label_words(label, key), start=True)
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

_DOB = _label_regex("DOB", "D.O.B", "Date of Birth", "Birth Date", "Year of Birth")
_NAME = _label_regex("Name", start=True)
_FATHER = _label_regex(
    "Father's Name", "Fathers Name", "Father Name", "Father", start=True
)
# "Address:" or "Address" alone; not a title such as "Address proof".
_ADDRESS = re.compile(rf"(?i){LINE_START}(?:address|addr\.?)\s*(?:[:\-]|$)")
_CARE_OF = re.compile(r"(?i)^\s*[CDSWH]\s*/\s*O\b[:.\s]*")
_VALID = _label_regex(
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
                before = _name_before(lines, _DOB)
                found = before[-1] if before else NOT_FOUND
            out[key] = found
        elif key == "date_of_birth":
            if qr and qr.date_of_birth:
                out[key] = (qr.date_of_birth, qr_conf)
            else:
                out[key] = date_after(lines, _DOB)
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
            found = date_after(lines, _DOB)
            if found == NOT_FOUND:
                dates = _dates(lines)
                found = uncertain(dates[0][0], dates[0][1]) if dates else NOT_FOUND
            out[key] = found
        else:
            out[key] = generic(lines, key, label)
    return out


_DL_NO = _label_regex(
    "DL No",
    "D.L. No",
    "DL Number",
    "Licence No",
    "License No",
    "Licence Number",
    "License Number",
)


def read_dl(lines, specs, qr) -> dict[str, Found]:
    out: dict[str, Found] = {}
    for key, label in specs:
        if key == "licence_number":
            out[key] = _token_search(lines, v.clean_licence, _DL_NO)
        elif key == "name":
            out[key] = _name_labelled(lines)
        elif key == "valid_until":
            found = date_after(lines, _VALID, latest=True)
            out[key] = found if found != NOT_FOUND else latest_date(lines)
        elif key == "date_of_birth":
            out[key] = date_after(lines, _DOB)
        else:
            out[key] = generic(lines, key, label)
    return out


_REGN = _label_regex(
    "Regn No",
    "Regn. No",
    "Reg No",
    "Registration No",
    "Registration Number",
    "Regn Number",
    "Vehicle No",
)
_OWNER = _label_regex(
    "Owner Name", "Owner's Name", "Owners Name", "Name of Owner", "Owner", start=True
)
_CHASSIS = _label_regex("Chassis No", "Chassis Number", "Chassis", "Ch No", "VIN")
_ENGINE = _label_regex("Engine No", "Engine Number", "Engine", "Motor No", "Eng No")
_CLASS = _label_regex("Vehicle Class", "Class of Vehicle", "Veh Class", "Body Type")
_FUEL = _label_regex("Fuel Type", "Fuel Used", "Type of Fuel", "Fuel")
_REG_DATE = _label_regex(
    "Date of Registration",
    "Registration Date",
    "Regn Date",
    "Regn. Date",
    "Reg Date",
    "Date of Regn",
    "Reg. Date",
)
_FUEL_WORDS = re.compile(
    r"(?i)\b(PETROL/CNG|PETROL/LPG|PETROL/HYBRID|DIESEL/HYBRID|PETROL|DIESEL|"
    r"CNG|LPG|LNG|ELECTRIC\(BOV\)|ELECTRIC|EV|HYBRID|BATTERY|ETHANOL|HYDROGEN)"
    r"(?![A-Za-z])"
)


def read_rc(lines, specs, qr) -> dict[str, Found]:
    out: dict[str, Found] = {}
    for key, label in specs:
        if key == "registration_number":
            out[key] = _token_search(lines, v.clean_registration, _REGN)
        elif key == "owner_name":
            found = after_label(
                lines, _OWNER, accept=lambda s: clean_name(s) is not None
            )
            out[key] = uncertain(clean_name(found[0]), found[1]) if found else NOT_FOUND
        elif key == "chassis_number":
            out[key] = identifier_after(lines, _CHASSIS, vin=True)
        elif key == "engine_number":
            out[key] = identifier_after(lines, _ENGINE, vin=False)
        elif key == "vehicle_class":
            found = after_label(lines, _CLASS)
            out[key] = uncertain(found[0], found[1]) if found else NOT_FOUND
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
            out[key] = date_after(lines, _REG_DATE)
        elif key in ("valid_until", "fitness_valid_until", "registration_valid_until"):
            found = date_after(lines, _VALID, latest=True)
            out[key] = found if found != NOT_FOUND else generic(lines, key, label)
        else:
            out[key] = generic(lines, key, label)
    return out


_POLICY = _label_regex(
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
                out[key] = uncertain(word.strip(_SEPARATORS + ","), found[1])
            else:
                out[key] = NOT_FOUND
        elif key == "valid_until":
            out[key] = insurance_valid_until(lines)
        else:
            # The vehicle's numbers by their own labels and formats.
            out[key] = _vehicle_common(lines, key, label)
    return out


_PREVIOUS = re.compile(r"(?i)\b(previous|prev|old|last|expired|earlier)\b")
_PERIOD = re.compile(
    r"(?i)period\s*of\s*(insurance|cover)|policy\s*period|cover\s*period|"
    r"\bvalid\s*from\b|\beffective\s*from\b"
)
_STRICT_VALID = _label_regex(
    "Valid Till", "Valid Upto", "Valid Up to", "Valid until", "Valid To", "To midnight"
)


def insurance_valid_until(lines: list[Line]) -> Found:
    """A policy's end date: the latest date of its period line ("Period of
    Insurance 02/01/2026 To 01/01/2027"), else after a "valid till" label,
    else after a bare "Expiry" label or the latest date (flagged). Dates on
    lines about the previous policy are never taken."""
    current = [ln for ln in lines if not _PREVIOUS.search(ln.text)]
    for i, ln in enumerate(current):
        if not _PERIOD.search(ln.text):
            continue
        for row in current[i : i + 2]:
            dates = [
                v.clean_date(m.group(0)) for m in v.DATE_PATTERN.finditer(row.text)
            ]
            dates = [d for d in dates if d]
            if dates:
                return formatted(max(dates), row.confidence)
    found = date_after(current, _STRICT_VALID, latest=True)
    if found != NOT_FOUND:
        return found
    found = date_after(current, _VALID, latest=True)
    if found != NOT_FOUND:
        return uncertain(*found)
    return latest_date(current)


def read_puc(lines, specs, qr) -> dict[str, Found]:
    out: dict[str, Found] = {}
    for key, label in specs:
        if key == "valid_until":
            found = date_after(lines, _VALID, latest=True)
            out[key] = found if found != NOT_FOUND else latest_date(lines)
        elif key == "registration_number":
            out[key] = _token_search(lines, v.clean_registration, _REGN)
        else:
            out[key] = generic(lines, key, label)
    return out


_HOLDER = _label_regex(
    "Consumer Name",
    "Customer Name",
    "Name of Consumer",
    "Card Holder",
    "Head of Family",
    "Name",
    start=True,
)


def read_address_proof(lines, specs, qr) -> dict[str, Found]:
    out: dict[str, Found] = {}
    for key, label in specs:
        if key == "name":
            found = after_label(
                lines, _HOLDER, accept=lambda s: clean_name(s) is not None
            )
            out[key] = uncertain(clean_name(found[0]), found[1]) if found else NOT_FOUND
        elif key == "address":
            out[key] = multi_line_after(lines, _ADDRESS)
        else:
            out[key] = generic(lines, key, label)
    return out


_CONSUMER = _label_regex(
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
_AMOUNT = _label_regex(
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
                out[key] = uncertain(word.strip(_SEPARATORS + ","), found[1])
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
            out[key] = _token_search(lines, v.clean_registration, _REGN)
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
_MOBILE_LABEL = _label_regex(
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
_EMAIL_LABEL = _label_regex("E-mail ID", "Email ID", "E-mail", "Email", "Mail ID")
# Addresses printed by the issuer (help desks), never the person's.
_ISSUER_EMAIL = re.compile(r"(?i)@(?:[a-z0-9-]+\.)*(?:gov\.in|nic\.in|uidai)")


# The person's own mobile: only these labels keep the engine's confidence
# ("Contact" and "Tel" numbers are often a centre's or an office's).
_OWN_MOBILE_LABEL = _label_regex(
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


_GENDER_LABEL = _label_regex("Gender", "Sex")


def person_gender(lines: list[Line]) -> Found:
    """'Gender: F' / 'Sex: M' first, else a printed gender word."""
    found = after_label(
        lines,
        _GENDER_LABEL,
        accept=lambda s: (
            normalize_gender(s.split()[0] if s.split() else "") is not None
        ),
        lookahead=1,
    )
    if found:
        return uncertain(normalize_gender(found[0].split()[0]), found[1])
    return gender_in(lines)


# The label names something else: "Name of Branch", "Name & Address of
# the CSC".
_NAME_OF = re.compile(r"(?i)^\s*(?:of|&|and)\b")
_NOT_A_PERSON = re.compile(
    r"(?i)\bCSC\b|centre|center|kendra|branch|bank|office|services|"
    r"enterprises|digital|seva|store|agency|limited|\bltd\b|pvt|company|"
    r"department|authority|corporation"
)


# "Customer Name", "Applicant's Name", "Name of Applicant" ...
_PERSON_NAME_LABEL = re.compile(
    rf"(?i){LINE_START}(?:(?:customer|applicant|consumer|account\s*holder|"
    r"holder|candidate|student|patient|insured|proposer|beneficiary)'?s?\s+name"
    r"|name\s+of\s+(?:the\s+)?(?:customer|applicant|consumer|account\s*holder|"
    r"holder|candidate|student|patient|insured|proposer|beneficiary))\b"
)


def person_name(lines: list[Line]) -> Found:
    """The name after a "Name" label: on the label's line, or on the next
    line when the label stands alone. Never another person's (father,
    owner...) and never the centre's, issuer's, bank's or branch's name."""
    skip = re.compile(r"(?i)father|mother|husband|guardian|owner|s/o|d/o|w/o")
    for i, ln in enumerate(lines):
        m = _PERSON_NAME_LABEL.search(ln.text) or _NAME.search(ln.text)
        if not m or skip.search(ln.text):
            continue
        rest = ln.text[m.end() :]
        if _NAME_OF.match(rest) or _NOT_A_PERSON.search(rest):
            continue
        rest = rest.strip(_SEPARATORS)
        if rest:
            candidate, conf = rest, ln.confidence
        elif i + 1 < len(lines):
            candidate, conf = lines[i + 1].text, lines[i + 1].confidence
        else:
            continue
        name = clean_name(candidate)
        if name and not _NOT_A_PERSON.search(name):
            return uncertain(name, conf)
    return NOT_FOUND


# A line with a date label of its own: its date is not a date of birth.
_OTHER_DATE_LABEL = re.compile(
    r"(?i)issue|expir|valid|\bfrom\b|\bto\b|date\s*of(?!\s*birth)|"
    r"\b(bill|due|print|reading|payment|txn|application|regn?|registration)\b"
    r"[\s.]*(date|dt)"
)


def person_dob(lines: list[Line]) -> Found:
    """The date of birth: after the DOB label on its own line, or on the
    line just below (flagged) unless that line carries another date label;
    else a year after "Year of Birth"/"YOB" (flagged)."""
    for i, ln in enumerate(lines):
        m = _DOB.search(ln.text)
        if not m:
            continue
        rest = ln.text[m.end() :]
        nxt = _OTHER_DATE_LABEL.search(rest)
        if nxt:
            rest = rest[: nxt.start()]
        dates = [v.clean_date(d.group(0)) for d in v.DATE_PATTERN.finditer(rest)]
        dates = [d for d in dates if d]
        if dates:
            return formatted(dates[0], ln.confidence)
        if rest.strip(_SEPARATORS) or i + 1 >= len(lines):
            continue
        below = lines[i + 1]
        if _OTHER_DATE_LABEL.search(below.text) or _DOB.search(below.text):
            continue
        dates = [v.clean_date(d.group(0)) for d in v.DATE_PATTERN.finditer(below.text)]
        dates = [d for d in dates if d]
        if dates:
            return uncertain(dates[0], below.confidence)
    year = after_label(
        lines,
        _label_regex("Year of Birth", "YOB"),
        accept=lambda t: re.match(r"^(19|20)\d{2}\b", t) is not None,
        lookahead=1,
    )
    if year:
        return uncertain(year[0][:4], year[1])
    return NOT_FOUND


# A line that starts another labelled value ends an address.
_NEXT_LABEL = re.compile(
    r"(?i)^\s*(?:mobile|mob|phone|ph|tel|cell|contact|e-?mail|gender|sex|dob|"
    r"d\.o\.b|date|year\s*of\s*birth|consumer|bill|tariff|account|a/c|"
    r"amount|due|load|sanctioned|meter|units|k\s*no|rr\s*no|customer|ifsc|"
    r"name|father|husband|aadh?aa?r|pan|vid|valid|issue|signature|category|"
    r"connection|service|ward|age)\b"
    r"|^\s*[A-Za-z][A-Za-z .&/']{0,30}:"
)


_INLINE_LABEL = re.compile(
    r"(?i)\s(?:mobile|mob|phone|ph|tel|e-?mail|consumer|bill|tariff|account|"
    r"a/c|dob|date)\b"
)


def person_address(lines: list[Line]) -> Found:
    """The address after "Address"/"Addr", up to a PIN code, the next
    labelled line (mobile, consumer no., bill date, tariff...) or 6 lines."""
    stop = re.compile(r"(?i)\b(VID|AADHAAR|HELP|WWW|UIDAI|1947)\b|@")
    pin = re.compile(r"(?<!\d)\d{6}(?!\d)")
    for i, ln in enumerate(lines):
        m = _ADDRESS.search(ln.text)
        if not m:
            continue
        rest = ln.text[m.end() :].strip(_SEPARATORS)
        inline = _INLINE_LABEL.search(rest)
        if inline:
            rest = rest[: inline.start()].strip(_SEPARATORS + ",")
        parts = [rest] if rest else []
        confs = [ln.confidence] if rest else []
        ended = bool(inline) or bool(pin.search(rest))
        for nxt in lines[i + 1 : i + 7]:
            if (
                ended
                or stop.search(nxt.text)
                or _NEXT_LABEL.search(nxt.text)
                or _is_mostly_digits(nxt.text)
            ):
                break
            parts.append(nxt.text.strip())
            confs.append(nxt.confidence)
            ended = bool(pin.search(nxt.text))
        if not parts:
            continue
        address = strip_care_of(" ".join(" ".join(parts).split()).strip(" ,"))
        return uncertain(address, min(confs)) if address else NOT_FOUND
    return NOT_FOUND


def person_field(lines: list[Line], key: str) -> Found:
    """The new-customer form's fields from any document: name after a
    "Name" label, date of birth after DOB / Date of Birth / Year of Birth,
    a gender word, the address after "Address"/"Addr", a mobile number and
    an e-mail address. Nothing is guessed: a value without its label (other
    than gender, mobile and e-mail, which are recognised by their form) is
    not found."""
    if key == "name":
        return person_name(lines)
    if key == "date_of_birth":
        return person_dob(lines)
    if key == "gender":
        return person_gender(lines)
    if key == "address":
        return person_address(lines)
    if key == "mobile":
        return mobile_number(lines)
    if key == "email":
        return email_address(lines)
    return NOT_FOUND


# --- more vehicle documents -----------------------------------------------

_PERMIT_VALID = _label_regex(
    "Permit Valid Upto",
    "Permit Valid Up to",
    "Permit Valid Till",
    "Validity of Permit",
    "Permit Validity",
)
_FITNESS_VALID = _label_regex(
    "Fitness Valid Upto",
    "Fitness Valid Up to",
    "Fitness Valid Till",
    "Fit Upto",
    "Certificate Valid Upto",
    "Certificate Valid Till",
    "Valid Upto",
    "Valid Till",
)
_TAX_VALID = _label_regex(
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
    general "Valid Upto"-style label, else the latest date (flagged)."""
    for label in (*labels, _VALID):
        found = date_after(lines, label, latest=True)
        if found != NOT_FOUND:
            return found
    return latest_date(lines)


def _vehicle_common(lines: list[Line], key: str, label: str) -> Found:
    if key == "registration_number":
        return _token_search(lines, v.clean_registration, _REGN)
    if key == "chassis_number":
        return identifier_after(lines, _CHASSIS, vin=True)
    if key == "engine_number":
        return identifier_after(lines, _ENGINE, vin=False)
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
            found = after_label(lines, _CLASS)
            out[key] = uncertain(found[0], found[1]) if found else NOT_FOUND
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
