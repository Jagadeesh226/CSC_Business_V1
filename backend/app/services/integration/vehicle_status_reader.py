"""Reader for a vehicle status screenshot (client Phase 5).

Employees upload a phone screenshot from a vehicle-search app. It shows
label/value rows: labels on the left, values on the right of the same row,
e.g. "Fitness Valid UpTo   29-Jul-2028". A long label may wrap onto a
second line ("National Permit Valid" / "UpTo"), with its value beside the
first line or between the two.

``read_vehicle_status`` turns OCR boxes into those values:

1. Each box is matched against the known labels (letters and digits only,
   case ignored, so "Upto" and "UpTo" are the same). A box that is the
   start of a label is joined with the box below it in the label column
   (a wrapped label). A box holding a label and its value ("Fuel Type:
   PETROL") is split. Small OCR slips in long labels are tolerated (a
   close match), but such a label never makes its value look confident.
2. Every other box is a value: it belongs to the nearest label on its row
   (vertically) whose right edge is to its left. A label keeps the value
   row closest to its own middle.
3. Values are cleaned: dates "29-Jul-2028" -> "2028-07-29" (impossible
   dates are dropped, never guessed), Yes/No -> "yes"/"no", the vehicle
   number checked as a registration number, text tidied.

Confidence follows ``ocr_fields``: a date or Yes/No under an exactly
matching label keeps the engine's confidence (``formatted``); free text
(class, fuel, authority, status, emission norm) has no check, so it is
always capped below the review threshold (``uncertain``).

The owner name on these screenshots is partly starred ("V****L C*****N");
it is recognised as a label only so that its value is never taken for
anything else, and it is never returned.

Nothing here logs; values never leave except as the return value.
"""

import re
from collections.abc import Callable
from dataclasses import dataclass
from difflib import SequenceMatcher

from app.services.integration import ocr_validators as v
from app.services.integration.ocr_fields import (
    NOT_FOUND,
    Found,
    Line,
    formatted,
    uncertain,
)

# Label key -> spellings (letters and digits only, lower case). Short ones
# only ever match exactly.
LABELS: dict[str, tuple[str, ...]] = {
    "registration_number": (
        "vehiclenumber",
        "vehicleno",
        "registrationnumber",
        "registrationno",
        "regnno",
        "regno",
        "rcnumber",
    ),
    "owner_name": ("ownername", "owner", "nameofowner"),
    "registering_authority": (
        "registeringauthority",
        "registrationauthority",
        "rtoname",
        "rto",
    ),
    "vehicle_class": ("vehicleclass", "classofvehicle", "vehicletype"),
    "fuel_type": ("fueltype", "fuel"),
    "emission_norm": ("emissionnorm", "emissionnorms", "fuelnorm", "fuelnorms"),
    "vehicle_age": ("vehicleage", "age"),
    "hypothecated": ("hypothecated", "hypothecation", "financed"),
    "vehicle_status": ("vehiclestatus", "rcstatus", "status"),
    "registration_date": (
        "registrationdate",
        "dateofregistration",
        "regndate",
        "regdate",
    ),
    "fitness_valid_until": (
        "fitnessvalidupto",
        "fitnessupto",
        "fitnessvalidtill",
        "fitnessvalidity",
    ),
    "tax_valid_until": (
        "taxvalidupto",
        "taxupto",
        "taxvalidtill",
        "mvtaxvalidupto",
        "roadtaxvalidupto",
    ),
    "insurance_valid_until": (
        "insurancevalidupto",
        "insuranceupto",
        "insurancevalidtill",
        "insuranceexpiry",
    ),
    "pucc_valid_until": (
        "puccvalidupto",
        "pucvalidupto",
        "puccupto",
        "pucupto",
        "puccvalidtill",
    ),
    "permit_valid_until": ("permitvalidupto", "permitupto", "permitvalidtill"),
    "national_permit_valid_until": (
        "nationalpermitvalidupto",
        "nationalpermitupto",
        "nationalpermitvalidtill",
    ),
    # Rows these screenshots also show that are not wanted (review S-2):
    # they are labels so that they never pass for a wanted one (a close
    # match) and their values never go to a neighbouring label.
    "other": (
        "rcvalidupto",
        "rcvalidity",
        "rcvalidtill",
        "registrationvalidupto",
        "registrationvalidity",
        "regnvalidupto",
        "nationalpermitno",
        "nationalpermitnumber",
        "nationalpermitvalidfrom",
        "nationalpermitissuedby",
        "permitno",
        "permitnumber",
        "permitvalidfrom",
        "permittype",
        "permitissuedby",
        "insurancecompany",
        "insurancecompanyname",
        "insurer",
        "insurancepolicyno",
        "insurancepolicynumber",
        "policyno",
        "policynumber",
        "insurancevalidfrom",
        "fitnessvalidfrom",
        "taxvalidfrom",
        "puccno",
        "puccnumber",
        "puccvalidfrom",
        "chassisno",
        "chassisnumber",
        "engineno",
        "enginenumber",
        "makermodel",
        "model",
        "seatcapacity",
        "color",
        "colour",
    ),
}
# Read but never returned (starred owner name), not used (vehicle age) or
# not wanted (other rows).
IGNORED = ("owner_name", "vehicle_age", "other")
# Spellings of unwanted rows beyond the list above: "... Valid From",
# "... Permit No", "RC Valid ...", "... Company".
_UNWANTED = re.compile(
    r"(validfrom|from)$"
    r"|(permit|policy|pucc|puc|insurance|fitness|certificate|chassis|engine)"
    r"(no|number)$"
    r"|^(rc|registration|regn)valid"
    r"|company$"
)
DATE_KEYS = (
    "registration_date",
    "fitness_valid_until",
    "tax_valid_until",
    "insurance_valid_until",
    "pucc_valid_until",
    "permit_valid_until",
    "national_permit_valid_until",
)
TEXT_KEYS = (
    "registering_authority",
    "vehicle_class",
    "fuel_type",
    "emission_norm",
    "vehicle_status",
)
FUZZY_MIN_LENGTH = 8  # shorter spellings only match exactly
FUZZY_RATIO = 0.85
PREFIX_MIN_LENGTH = 4
MAX_WRAP_LINES = 2
_YES = {"yes", "y", "true"}
_NO = {"no", "n", "false"}
_SEPARATORS = " :;-|."


def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", text.lower())


def _close(a: str, b: str) -> bool:
    return SequenceMatcher(None, a, b).ratio() >= FUZZY_RATIO


def match_label(text: str) -> tuple[str, bool] | None:
    """(key, exact) when the whole text is a label."""
    n = _norm(text)
    if not n:
        return None
    for key, spellings in LABELS.items():
        if n in spellings:
            return key, True
    if _UNWANTED.search(n):
        return "other", True
    if len(n) < FUZZY_MIN_LENGTH:
        return None
    best: tuple[float, str] | None = None
    for key, spellings in LABELS.items():
        for spelling in spellings:
            if len(spelling) < FUZZY_MIN_LENGTH:
                continue
            ratio = SequenceMatcher(None, n, spelling).ratio()
            if ratio >= FUZZY_RATIO and (best is None or ratio > best[0]):
                best = (ratio, key)
    return (best[1], False) if best else None


def _cut_short(text: str) -> bool:
    """The text is exactly the start of a longer label ("National Permit
    Valid"): the rest may be on the next line."""
    n = _norm(text)
    return len(n) >= PREFIX_MIN_LENGTH and any(
        spelling.startswith(n) and spelling != n
        for spellings in LABELS.values()
        for spelling in spellings
    )


def is_label_start(text: str) -> bool:
    """The text could be the first line of a wrapped label."""
    n = _norm(text)
    if len(n) < PREFIX_MIN_LENGTH:
        return False
    for spellings in LABELS.values():
        for spelling in spellings:
            if len(spelling) <= len(n):
                continue
            if spelling.startswith(n) or (
                len(n) >= FUZZY_MIN_LENGTH and _close(n, spelling[: len(n)])
            ):
                return True
    return False


def split_label(text: str) -> tuple[str, bool, str] | None:
    """(key, exact, value) when a box starts with a label and goes on with
    its value, e.g. "Fuel Type: PETROL"."""
    n = _norm(text)
    for key, spellings in LABELS.items():
        for spelling in sorted(spellings, key=len, reverse=True):
            if len(spelling) < 5 or not n.startswith(spelling) or n == spelling:
                continue
            # Where the label ends in the original text.
            seen = 0
            for index, ch in enumerate(text):
                if ch.isalnum():
                    seen += 1
                if seen == len(spelling):
                    rest = text[index + 1 :].strip(_SEPARATORS)
                    if rest:
                        return key, True, rest
                    break
    return None


@dataclass
class _Box:
    text: str
    confidence: float
    x0: float
    y0: float
    x1: float
    y1: float

    @property
    def middle(self) -> float:
        return (self.y0 + self.y1) / 2

    @property
    def height(self) -> float:
        return max(1.0, self.y1 - self.y0)


@dataclass
class _Label:
    key: str
    exact: bool
    x0: float
    y0: float
    x1: float
    y1: float
    # A value found in the label's own box ("Fuel Type: PETROL").
    inline: _Box | None = None

    @property
    def middle(self) -> float:
        return (self.y0 + self.y1) / 2


def _boxes(lines: list[Line]) -> list[_Box]:
    boxes = [_Box(ln.text, ln.confidence, ln.x0, ln.y0, ln.x1, ln.y1) for ln in lines]
    if boxes and all(b.x1 <= b.x0 and b.y1 <= b.y0 for b in boxes):
        # No positions (e.g. plain text): one line per row, in order, each
        # label's value being the next line. Shift values to the right so
        # they sit beside the label above them.
        out = []
        row = 0
        for b in boxes:
            labelled = match_label(b.text) is not None or is_label_start(b.text)
            if labelled:
                row += 1
                out.append(_Box(b.text, b.confidence, 0, row * 10, 10, row * 10 + 8))
            else:
                out.append(_Box(b.text, b.confidence, 20, row * 10, 30, row * 10 + 8))
        return out
    return boxes


def _find_labels(boxes: list[_Box]) -> tuple[list[_Label], list[_Box]]:
    """Labels (wrapped ones joined) and the remaining value boxes."""
    order = sorted(range(len(boxes)), key=lambda i: (boxes[i].middle, boxes[i].x0))
    used: set[int] = set()
    labels: list[_Label] = []
    for i in order:
        if i in used:
            continue
        box = boxes[i]
        # A label cut short is joined with its next line first; only then
        # may it count as a (close) label on its own.
        found = None if _cut_short(box.text) else match_label(box.text)
        if found is not None:
            used.add(i)
            labels.append(_Label(found[0], found[1], box.x0, box.y0, box.x1, box.y1))
            continue
        inline = split_label(box.text)
        if inline is not None:
            used.add(i)
            key, exact, rest = inline
            labels.append(
                _Label(
                    key,
                    exact,
                    box.x0,
                    box.y0,
                    box.x1,
                    box.y1,
                    inline=_Box(rest, box.confidence, box.x0, box.y0, box.x1, box.y1),
                )
            )
            continue
        if not is_label_start(box.text):
            continue
        # A wrapped label: the next boxes down in the same column.
        text, parts, last = box.text, [i], box
        joined = False
        for _ in range(MAX_WRAP_LINES):
            below = [
                j
                for j in order
                if j not in used
                and j not in parts
                and boxes[j].y0 >= last.middle
                and boxes[j].y0 - last.y1 <= last.height * 1.2
                and boxes[j].x0 < box.x1
                and boxes[j].x1 > box.x0
            ]
            if not below:
                break
            j = min(below, key=lambda k: boxes[k].y0)
            text, last = f"{text} {boxes[j].text}", boxes[j]
            parts.append(j)
            found = match_label(text)
            if found is not None:
                used.update(parts)
                labels.append(
                    _Label(
                        found[0],
                        found[1],
                        min(boxes[k].x0 for k in parts),
                        box.y0,
                        max(boxes[k].x1 for k in parts),
                        last.y1,
                    )
                )
                joined = True
                break
            if not is_label_start(text):
                break
        if not joined:
            # Not wrapped after all: a label on its own line ("Fuel"), or
            # one OCR cut short (a close match, never confident).
            found = match_label(box.text)
            if found is not None:
                used.add(i)
                labels.append(
                    _Label(found[0], found[1], box.x0, box.y0, box.x1, box.y1)
                )
    values = [b for i, b in enumerate(boxes) if i not in used]
    return labels, values


def _assign(labels: list[_Label], values: list[_Box]) -> dict[int, list[_Box]]:
    """Each value box goes to the nearest label (by middle) on its row that
    lies to its left."""
    heights = sorted(b.height for b in values) or [10.0]
    tolerance = heights[len(heights) // 2] * 0.6
    assigned: dict[int, list[_Box]] = {}
    for box in values:
        best: tuple[float, int] | None = None
        for index, label in enumerate(labels):
            if box.x0 < label.x1 - tolerance:
                continue  # not to the right of this label
            if not (label.y0 - tolerance <= box.middle <= label.y1 + tolerance):
                continue
            distance = abs(box.middle - label.middle)
            if best is None or distance < best[0]:
                best = (distance, index)
        if best is not None:
            assigned.setdefault(best[1], []).append(box)
    return assigned


def _value_row(label: _Label, boxes: list[_Box]) -> tuple[str, float] | None:
    """The row of boxes closest to the label's middle, joined left to
    right."""
    if label.inline is not None:
        return label.inline.text, label.inline.confidence
    if not boxes:
        return None
    nearest = min(boxes, key=lambda b: abs(b.middle - label.middle))
    row = [b for b in boxes if abs(b.middle - nearest.middle) <= nearest.height * 0.5]
    row.sort(key=lambda b: b.x0)
    text = " ".join(" ".join(b.text for b in row).split()).strip(_SEPARATORS)
    if not text:
        return None
    return text, min(b.confidence for b in row)


def label_values(lines: list[Line]) -> dict[str, tuple[str, float, bool]]:
    """Label key -> (raw value, confidence, label matched exactly).

    When a key is found more than once (review S-2), an exactly matched
    label beats a close one whatever their order, then a value that cleans
    (a date field only takes a date) beats one that does not, then the
    first one wins."""
    labels, values = _find_labels(_boxes(lines))
    assigned = _assign(labels, values)
    best: dict[str, tuple[tuple[bool, bool], tuple[str, float, bool]]] = {}
    for index, label in enumerate(labels):
        found = _value_row(label, assigned.get(index, []))
        if found is None:
            continue
        cleans = (
            label.key not in IGNORED
            and _clean(label.key, found[0], found[1], label.exact) != NOT_FOUND
        )
        rank = (label.exact, cleans)
        if label.key not in best or rank > best[label.key][0]:
            best[label.key] = (rank, (found[0], found[1], label.exact))
    return {key: value for key, (_rank, value) in best.items()}


def yes_no(text: str | None) -> str | None:
    n = _norm(text or "")
    if n in _YES:
        return "yes"
    if n in _NO:
        return "no"
    return None


def _date(text: str) -> str | None:
    """A date that is the whole value (with separators): "29-Jul-2028"."""
    m = v.DATE_PATTERN.search(text)
    if not m:
        return None
    leftover = (text[: m.start()] + text[m.end() :]).strip(_SEPARATORS + ",")
    if leftover:
        return None
    return v.clean_date(m.group(0))


def _text(text: str) -> str | None:
    value = " ".join(text.split()).strip(_SEPARATORS + ",")
    if not value or len(value) > 150 or "*" in value:
        return None
    return value


def _clean(key: str, raw: str, confidence: float, exact: bool) -> Found:
    keep: Callable[[str | None, float], Found] = formatted if exact else uncertain
    if key in DATE_KEYS:
        value = _date(raw)
        return keep(value, confidence) if value else NOT_FOUND
    if key == "hypothecated":
        value = yes_no(raw)
        return keep(value, confidence) if value else NOT_FOUND
    if key == "registration_number":
        value = v.clean_registration(raw)
        if value:
            return keep(value, confidence)
        compact = _norm(raw).upper()
        return uncertain(compact, confidence) if 4 <= len(compact) <= 15 else NOT_FOUND
    if key in TEXT_KEYS:
        value = _text(raw)
        return uncertain(value, confidence) if value else NOT_FOUND
    return NOT_FOUND


def read_vehicle_status(lines: list[Line], specs, qr=None) -> dict[str, Found]:
    """The reader for VEHICLE_STATUS_SCREENSHOT (see the module notes)."""
    found = label_values(lines)
    out: dict[str, Found] = {}
    for key, _label in specs:
        if key in IGNORED or key not in found:
            out[key] = NOT_FOUND
            continue
        raw, confidence, exact = found[key]
        out[key] = _clean(key, raw, confidence, exact)
    return out


NOT_STORED = "[not stored]"


def redact_raw_text(raw_text: str) -> str:
    """The screenshot's OCR text without the (starred) owner name (review
    N-2): a line holding a starred value, the owner name's value line and
    the value in an "Owner Name: ..." box become "[not stored]"."""
    out: list[str] = []
    after_owner = False
    for line in raw_text.split("\n"):
        if not line.strip():
            out.append(line)
            continue
        label = match_label(line)
        inline = split_label(line)
        if "*" in line:
            out.append(NOT_STORED)
            after_owner = False
        elif label is not None:
            out.append(line)
            after_owner = label[0] == "owner_name"
        elif inline is not None and inline[0] == "owner_name":
            cut = line.rfind(inline[2])
            out.append(f"{line[:cut].rstrip()} {NOT_STORED}")
            after_owner = False
        elif after_owner and inline is None and not is_label_start(line):
            out.append(NOT_STORED)
            after_owner = False
        else:
            out.append(line)
            after_owner = False
    return "\n".join(out)
