"""Whose document is this? The name, address, date of birth and gender for
the new-customer form from any document (owner, 25 Dec 2026: "make it compatible with any
documents").

Documents name their person in many ways: "Name", but also "Owner Name"
(RC), "Insured's Name" (policy), "Name of the Permit Holder", "Received
from" (receipt), "Elector's Name", "Surname" and "Given Name(s)"
(passport), "This is to certify that Shri ..." or a block "To, / name /
address". ``name`` tries them in an order that depends on the kind: on a
vehicle's papers the owner comes first, on other papers the owner comes
last (a rent agreement's owner is the landlord, not the customer).

Where the value stands is worked out from the boxes, not only from the
reading order: after the label in the same box, else in the box to its
right, else in the box under it. Two columns side by side are kept apart.

Never another person (father, nominee, agent, financier, previous owner)
and never the office, bank or company that issued the paper. Nothing here
can be checked by a format, so every value is flagged for a person
(``ocr_fields.uncertain``); what has no label or block is not found.

Nothing here logs; values never leave except as the return value.
"""

import re
from collections.abc import Iterable, Iterator

from app.services.integration import ocr_validators as v
from app.services.integration.ocr_fields import (
    DOB,
    LINE_START,
    NOT_FOUND,
    SEPARATORS,
    Found,
    Line,
    formatted,
    gender_in,
    is_mostly_digits,
    label_regex,
    looks_like_name,
    normalize_gender,
    strip_care_of,
    uncertain,
)

# ---------- where the value of a label stands ----------

BELOW = 2.6  # a value starts at most this many label heights under it


def _height(ln: Line) -> float:
    return max(1.0, ln.y1 - ln.y0)


def _middle(ln: Line) -> float:
    return (ln.y0 + ln.y1) / 2


def _same_row(a: Line, b: Line) -> bool:
    return abs(_middle(a) - _middle(b)) <= 0.6 * min(_height(a), _height(b))


def _right_of(lines: list[Line], ln: Line) -> Line | None:
    row = [o for o in lines if o is not ln and _same_row(o, ln)]
    right = [o for o in row if o.x0 >= ln.x1 - _height(ln)]
    return min(right, key=lambda o: o.x0, default=None)


def _under(lines: list[Line], ln: Line, reach: float = BELOW) -> Line | None:
    """The nearest box under ``ln`` in the same column."""
    height = _height(ln)
    column = [
        o
        for o in lines
        if o is not ln
        and _middle(o) > _middle(ln) + 0.6 * height
        and o.y0 - ln.y1 <= reach * height
        and o.x0 < ln.x1
        and o.x1 > ln.x0
    ]
    if not column:
        return None
    top = min(_middle(o) for o in column)
    # Of boxes on the same row, the one that starts nearest to the label.
    return min(
        (o for o in column if _middle(o) - top <= 0.5 * height),
        key=lambda o: abs(o.x0 - ln.x0),
    )


# ---------- labels ----------

# Any other printed label: it is never a value, and it ends an address.
_LABEL = re.compile(
    rf"(?i){LINE_START}(?:"
    r"regn?\b|regd\b|registration|registered\s*owner|chass?is|ch\.?\s*no|"
    r"engine\b|motor\s*(?:no|number)|e\.?\s*no\b|vin\b|"
    r"fuel\b|emission|vehicle|veh\b|class\b|colou?r|body\b|seating|standing|"
    r"unladen|laden|gross\s*(?:vehicle|weight|wt)|wheel\s*base|cubic|cylinder|horse|maker|mfr|mfg|"
    r"manufactur(?:er|ing|ed)|model\b|make\b|year\b|month\b|owner|insured|policy|premium|"
    r"nominee|agent|intermediary|broker|dealer|financ|hypothec|lease|"
    r"permit\b|route\b|fitness|tax\b|insurance|puc|valid(?:ity)?\b|period|from\b|to\b|"
    r"mobile|mob\b|phone|ph\b|tel\b|cell\b|contact|e-?mail|fax\b|"
    r"gender|sex\b|d\.?\s?o\.?\s?b\b|date\b|dt\b|year\s*of\s*birth|age\b|"
    r"place\b|national|country|type\b|su(?:rn|m)ame|given\s*name|first\s*name|"
    r"middle\s*name|last\s*name|name\b|full\s*name|add\b|addr|permanent|"
    r"present\b|temporary|father|mother|husband|wife|spouse|guardian|"
    r"son\b|daughter|[sdwc]\s*/\s*[wdo]|relation|care\s*of|"
    r"consumer|customer|account|a/?c\b|ca\s*no|k\s*no|rr\s*no|cif\b|ifsc|"
    r"micr|branch|bill(?:ed|ing)?\b|due\b|tariff|amount|load\b|sanctioned|meter|units|"
    r"receipt|received|paid|invoice|gst|hsn|item\b|qty|total|signature|"
    r"sign\b|serial|sr\.?\s*no|sl\.?\s*no|s\.\s*no|no\b|number\b|card\b|"
    r"shop\b|category|connection|service|ward\s*no|issu(?:e|ed|ing)\b|expir|purpose|"
    r"remarks?\b|note\b|pan\b|vid\b|epic\b|aadh?aa?r|blood|occupation|"
    r"head\s*of|elector|dear\b|sub(?:ject)?\b|ref\b"
    r")"
    r"|^\s*[A-Za-z][A-Za-z .&/']{0,30}:"
)
# Not a label though it looks like one: "Tel Road", "Ward No 5, ...".
_ADDRESS_START = re.compile(
    r"(?i)^\s*(?:h\.?\s*(?:no|n)\b|house|flat|door|plot|shop\s*no|ward|"
    r"[sdwch]\s*/\s*o\b|care\s*of|c/o|near\b|opp\b|behind\b|at\b|post\b|"
    r"village|vill\b|taluka|tal\b|dist)"
)
# Somebody else: the label names another person than the customer.
_OTHER_PERSON = re.compile(
    r"(?i)father|mother|husband|wife|spouse|guardian|nominee|appointee|"
    r"witness|agent|intermediary|broker|dealer|financ|hypothec|previous|"
    r"\bprev\b|\bold\b|transferor|seller|driver|introducer|maker|model|"
    r"landlord|lessor|licensor|doctor|officer|authority|"
    r"[sdw]\s*/\s*[wdo]\b"
)
_ISSUER = re.compile(
    r"(?i)\b(?:csc|cent(?:re|er)|kendra|branch|bank|office|services|"
    r"enterprises|digital|seva|stores?|agency|limited|ltd|pvt|company|"
    r"department|dept|authority|corporation|insurer|directorate|board|"
    r"council|panchayat|university|school|college|hospital)\b"
)
# What a receipt was paid with is not who paid it.
_PAYMENT = re.compile(
    r"(?i)^(?:cash|upi|card|cheque|check|dd|neft|rtgs|imps|online|net\s*banking|"
    r"wallet|debit|credit)\b"
)
# Printed beside or under a name label, but nobody's name.
_NO_NAME = re.compile(
    r"(?i)^(?:petrol|diesel|cng|lpg|electric|hybrid|individual|self|same|nil|"
    r"none|not|the|above|as|to|yes|no)\b"
)
# On a poor photo "rn" and "m", "n" and "m", "O" and "0" look the same.
_WORD_NAME = r"na(?:m|rn|n)e"
_WORD_OWNER = r"(?:(?:regd?\.?|registered|vehicle|present|current)\s*)?[o0]wner"


def _role(word: str, bare: bool = True) -> str:
    """The ways a label names the person in this role: "Owner's Name",
    "Name of the Owner", "Full name of registered owner" and, standing
    alone, "Owner" / "Owner:" (never "Owner Serial")."""
    of = rf"(?:full\s*)?{_WORD_NAME}\s*of\s*(?:the\s*)?{word}(?:\s*\(s\)|'?s)?"
    forms = [
        of + r"(?:\s*of\s*(?:the\s*)?vehicle)?",
        rf"{word}(?:\s*\(s\)|'?s|s')?\s*(?:full\s*)?{_WORD_NAME}(?:\s*\(s\))?",
    ]
    if bare:
        forms.append(rf"{word}(?:'?s)?(?=\s*(?:[:\-]|$))")
    return "|".join(forms)


def _labels(*roles: str) -> re.Pattern:
    """At the start of a box, or further on in one that holds several
    ("Regn No: GA07.. Owner Name: ..."), but never inside a word."""
    return re.compile(rf"(?i)(?:{LINE_START}|(?<=[\s:;,/|.]))(?:{'|'.join(roles)})")


OWNER = _labels(_role(_WORD_OWNER))
INSURED = _labels(
    _role("insured"),
    _role(r"policy\s*holder"),
    _role("proposer"),
)
HOLDER = _labels(
    _role(r"permit\s*holder"),
    _role("holder"),
    _role("permittee"),
    r"received\s*(?:with\s*thanks\s*)?from",
    r"paid\s*by",
    r"deposited\s*by",
    _role("payer"),
    _role("remitter"),
)
PERSON = _labels(
    *(
        _role(word, bare=False)
        for word in (
            "customer",
            "applicant",
            "consumer",
            r"account\s*holder",
            r"a/?c\s*holder",
            r"card\s*holder",
            r"permit\s*holder",
            "holder",
            "candidate",
            "student",
            "patient",
            "insured",
            r"policy\s*holder",
            "proposer",
            "beneficiary",
            "elector",
            "voter",
            "employee",
            "subscriber",
            "member",
            "licensee",
            "proprietor",
            "pensioner",
            "farmer",
            "buyer",
            "purchaser",
            "transferee",
            "party",
            "depositor",
            r"tax\s*payer",
            "assessee",
            "deponent",
            "tenant",
            r"head\s*of\s*(?:the\s*)?(?:family|household)",
        )
    ),
    r"a/?c\s*name",
    r"account\s*name",
    r"head\s*of\s*(?:the\s*)?(?:family|household)",
    r"(?:bill(?:ed)?|sold)\s*to",
    # Alone only with a colon ("Customer: Asha Naik"), never a heading.
    r"(?:customer|applicant|consumer|patient|student|buyer|tenant|member|"
    r"employee)\s*(?=:)",
)
NAME = re.compile(rf"(?i){LINE_START}(?:full\s*)?{_WORD_NAME}(?![A-Za-z])")
# "... (in English)", "... in full", "... as per Aadhaar": still the label.
_HOW = re.compile(
    r"(?i)^\s*(?:\((?:in|as)\b[^)]*\)|in\s*(?:full|english|block\s*letters|capitals?)\b|"
    r"as\s*(?:per|in|on)\s+\w+)"
)
SURNAME = re.compile(
    rf"(?i){LINE_START}(?:su(?:rn|m)a[mn]e|last\s*name|family\s*name)\b"
)
GIVEN = re.compile(
    rf"(?i){LINE_START}(?:given\s*names?(?:\s*\(s\))?|first\s*name)(?![A-Za-z])"
)
# "Name & Address of the Insured": the name, then the address, in one block.
_AND_ADDRESS = re.compile(
    r"(?i)^\s*(?:&|and|/|,)\s*(?:full\s*)?(?:postal\s*)?address(?:es)?\b"
    r"(?:\s*of\s*(?:the\s*)?(?:regd?\.?\s*|registered\s*)?"
    r"(?:owner|insured|policy\s*holder|proposer|permit\s*holder|holder|"
    r"consumer|customer|applicant|buyer|purchaser)(?:'?s)?)?"
)
_OF = re.compile(r"(?i)^\s*(?:of|&|and)\b")

ADDRESS = re.compile(
    rf"(?i){LINE_START}"
    r"(?:(?:full|permanent|present|current|postal|residential|residence|"
    r"communication|correspondence|mailing|owner'?s?|insured'?s?|holder'?s?|"
    r"customer'?s?|consumer'?s?|billing)\s*)*"
    r"(?:address|addr?\.?)"
    r"(?:\s*of\s*(?:the\s*)?(?:regd?\.?\s*|registered\s*)?"
    r"(?:owner|insured|holder|permit\s*holder|applicant|customer))?"
    r"(?:\s*\([^)]*\))?\s*(?:[:\-]|$)"
)

# ---------- the name itself ----------

_TITLE = re.compile(
    r"(?i)^(?:"
    r"(?:mr|mrs|miss|smt|shrimati|m/s)(?:\.\s*|\s+)"
    r"|(?:ms|kum|dr|sh)\.\s*"
    # Also the start of a name (Shri Kant, M S ...): only before two words.
    r"|(?:ms|kum|dr|sh|shri|shree|sri)\.?\s+(?=\S+\s+\S)"
    r"|(?:shri|shree|sri)\.\s*"
    r")"
)
# The name ends where the relation, another label or a remark begins.
_NAME_END = re.compile(
    r"(?i)[\s,(]+(?:[sdwch]\s*/\s*o\b|s\s*/\s*[wd]\s*/|"
    r"(?:son|daughter|wife|husband|father|resident|residing|aged|age|r/o)\b|"
    r"(?:mobile|mob|phone|ph|dob|d\.o\.b|address|gender|sex|regn?|reg|chass?is|"
    r"engine|owner|serial|e-?mail|pan|aadh?aa?r|policy|fuel|date|vehicle)\b)"
    r"|\s*[(,;:|]|\s+\d"
)
_COMPANY = re.compile(r"^[A-Za-z][A-Za-z0-9 .,'&/()-]{2,98}$")


def clean(text: str, company: bool = False) -> str | None:
    """A person's name without title and relation ("Mr. Ravi Naik S/O
    ..." -> "Ravi Naik"), else None. ``company``: an owner or policy
    holder may also be a firm."""
    name = " ".join(text.replace("_", " ").split()).strip(SEPARATORS + ",")
    name = _TITLE.sub("", name)
    end = _NAME_END.search(name)
    if end:
        name = name[: end.start()]
    name = name.strip(SEPARATORS + ",")
    if len(name) < 3 or any(rule.match(name) for rule in (_LABEL, _PAYMENT, _NO_NAME)):
        return None
    if company and _ISSUER.search(name):
        return name if _COMPANY.match(name) else None
    if not looks_like_name(name) or _ISSUER.search(name):
        return None
    return name


def _values(
    lines: list[Line], ln: Line, rest: str
) -> Iterator[tuple[str, float, Line]]:
    """The places a label's value may stand, the likeliest first: after it
    in the same box, to its right, under it. A box that is itself a label
    is no value."""
    if rest.strip(SEPARATORS + "'"):
        yield rest, ln.confidence, ln
        return
    for box in (_right_of(lines, ln), _under(lines, ln)):
        if box is not None and not _LABEL.match(box.text):
            yield box.text, box.confidence, box


Spot = tuple[str, float, Line]  # the name, its confidence and its box


def _labelled(lines: list[Line], label: re.Pattern, company: bool) -> Iterator[Spot]:
    for ln in lines:
        for m in label.finditer(ln.text):
            if _OTHER_PERSON.search(ln.text[: m.end()]):
                continue
            rest = _HOW.sub("", ln.text[m.end() :])
            both = _AND_ADDRESS.match(rest)
            if both:
                rest = rest[both.end() :]
            if _OF.match(rest) or _ISSUER.search(rest) and not company:
                continue
            for text, conf, box in _values(lines, ln, rest):
                found = clean(text, company)
                if found:
                    yield found, conf, box


def _passport(lines: list[Line]) -> Spot | None:
    """Surname and given names are printed apart."""

    def after(label: re.Pattern) -> Spot | None:
        return next(_labelled(lines, label, False), None)

    given, surname = after(GIVEN), after(SURNAME)
    if given is None:
        return None
    if surname is None:
        return given
    return f"{given[0]} {surname[0]}", min(given[1], surname[1]), given[2]


_CERTIFIED = re.compile(
    r"(?i)\bcerti?f(?:y|ied)\s*that\s*,?\s*(?P<title>(?:shri?|shree|sri|smt|kum(?:ari)?|"
    r"mr|mrs|ms|miss|dr)\b\.?\s*(?:/\s*(?:shri|smt|kum|mr|mrs|ms|miss)\b\.?\s*)*)?"
    r"(?P<rest>.+)"
)
_SENTENCE = re.compile(
    r"(?i)[\s,]+(?:[sdwc]\s*/\s*o\b|son\b|daughter\b|wife\b|aged?\b|is\b|has\b|"
    r"was\b|resid|r/o\b|bearing\b|holding\b|holder\b|born\b|who\b)"
)


def _certified(lines: list[Line]) -> Spot | None:
    """ "This is to certify that Shri X son of Y ...", over two lines too."""
    for ln in lines:
        if not re.search(r"(?i)\bcerti?f(?:y|ied)\s*that\b", ln.text):
            continue
        after = _under(lines, ln, reach=1.6)
        text = ln.text + (f" {after.text}" if after is not None else "")
        m = _CERTIFIED.search(text)
        if not m:
            continue
        end = _SENTENCE.search(m["rest"])
        if not end:
            continue
        found = clean(m["rest"][: end.start()])
        if found:
            return found, ln.confidence, ln
    return None


def _addressed(lines: list[Line]) -> Spot | None:
    """A letter's "To," with the name under it and an address with a PIN
    code under that: only the whole block is evidence."""
    for ln in lines:
        if not re.match(r"(?i)^\s*to\s*[,:.\-]*\s*$", ln.text):
            continue
        box = _under(lines, ln)
        found = clean(box.text) if box is not None else None
        if found and _PIN.search(_block(lines, box)[0]):
            return found, box.confidence, box
    return None


# Kinds of paper that belong to a vehicle: their person is its owner.
_OF_VEHICLE = {
    "RC": (OWNER, NAME, INSURED),
    "INSURANCE_POLICY": (INSURED, OWNER, PERSON, NAME),
    "PUC": (OWNER, NAME),
    "PERMIT": (HOLDER, OWNER, NAME),
    "FITNESS": (OWNER, NAME, HOLDER),
    "TAX": (OWNER, HOLDER, NAME),
}
VEHICLE_PAPERS = frozenset(_OF_VEHICLE)
_COMPANY_LABELS = (OWNER, INSURED, HOLDER)
_RENTED = re.compile(
    r"(?i)\brent(?:al|ed)?\b|\bleave\s*and\s*licen[cs]e\b|\btenan|\blessee\b|"
    r"\blandlord\b|\blicensor\b"
)


def _values_only(lines: list[Line]) -> list[Line]:
    """Without the boxes that hold only a colon or a dash: they stand
    between a label and its value."""
    return [ln for ln in lines if ln.text.strip(SEPARATORS + "=")]


def _find(lines: list[Line], kind: str | None) -> Spot | None:
    if kind in _OF_VEHICLE:
        for label in _OF_VEHICLE[kind]:
            spot = next(_labelled(lines, label, label in _COMPANY_LABELS), None)
            if spot:
                return spot
        return _addressed(lines)
    # "Name" and the like in the order printed: the customer's comes first.
    either = re.compile(f"{PERSON.pattern}|{NAME.pattern.removeprefix('(?i)')}")
    spot = (
        _passport(lines)
        or next(_labelled(lines, either, False), None)
        or _certified(lines)
        or _addressed(lines)
        or next(_labelled(lines, HOLDER, False), None)  # a receipt's payer
    )
    if spot is None and not any(_RENTED.search(ln.text) for ln in lines):
        spot = next(_labelled(lines, OWNER, False), None)
    return spot


def name(lines: list[Line], kind: str | None = None) -> Found:
    """Whose document this is (see the module's description)."""
    spot = _find(_values_only(lines), kind)
    return uncertain(spot[0], spot[1]) if spot else NOT_FOUND


# ---------- the address ----------

_PIN = re.compile(r"(?<!\d)\d{3}\s?\d{3}(?!\d)")
_STOP = re.compile(r"(?i)\b(?:VID|AADHAAR|HELP|WWW|UIDAI|1947)\b|@")
_INLINE_LABEL = re.compile(
    r"(?i)\s(?:mobile|mob|phone|ph|tel|e-?mail|consumer|bill|tariff|account|"
    r"a/c|dob|date|fuel|emission|engine|chass?is)\b"
)
ADDRESS_LINES = 6


def _is_label(text: str) -> bool:
    """A label, not a line of an address that begins like one ("S/O Ravi
    Naik, H No 12"); "S/O" alone is a label."""
    if re.match(r"(?i)^\s*[sdwch]\s*/\s*o\W*$", text):
        return True
    return bool(_LABEL.match(text) and not _ADDRESS_START.match(text))


def _ends(text: str) -> bool:
    return bool(_STOP.search(text)) or is_mostly_digits(text) or _is_label(text)


def _block(lines: list[Line], last: Line, parts: list[str] | None = None):
    """The lines that go on under ``last`` in its column, up to a PIN
    code, the next label or ``ADDRESS_LINES``: (text, confidence)."""
    parts = list(parts or [])
    confs = [last.confidence] if parts else []
    while len(parts) < ADDRESS_LINES and not (parts and _PIN.search(parts[-1])):
        box = _under(lines, last, reach=1.8)
        if box is None or _ends(box.text):
            break
        # In a table the next row's value has its label to the left.
        if any(
            _is_label(o.text) and _same_row(o, box) and _right_of(lines, o) is box
            for o in lines
        ):
            break
        parts.append(box.text.strip())
        confs.append(box.confidence)
        last = box
    text = " ".join(" ".join(parts).split()).strip(" ,")
    return text, min(confs, default=0.0)


def _address_at(lines: list[Line], ln: Line, rest: str) -> Found:
    rest = rest.strip(SEPARATORS)
    cut = _INLINE_LABEL.search(rest)
    if cut:
        rest = rest[: cut.start()].strip(SEPARATORS + ",")
        return uncertain(strip_care_of(rest), ln.confidence) if rest else NOT_FOUND
    if rest:
        text, conf = _block(lines, ln, [rest])
    else:
        first = next(
            (
                box
                for box in (_right_of(lines, ln), _under(lines, ln))
                if box is not None and not _ends(box.text)
            ),
            None,
        )
        if first is None:
            return NOT_FOUND
        text, conf = _block(lines, first, [first.text.strip()])
    text = strip_care_of(text)
    return uncertain(text, conf) if text else NOT_FOUND


def _issuers(lines: list[Line], ln: Line, label: str) -> bool:
    """The address of an office: its label says so, or the line above."""
    above = [o.text for o in lines if _under(lines, o, reach=1.2) is ln]
    return any(_ISSUER.search(text) for text in (label, *above))


def address(lines: list[Line], kind: str | None = None) -> Found:
    """The person's address: on a vehicle's papers the one after their
    name (the insurer's or the transport office's own comes before it);
    else the first one labelled, or the block under their name."""
    lines = _values_only(lines)
    spot = _find(lines, kind)
    labelled = [(ln, m) for ln in lines if (m := ADDRESS.search(ln.text))]
    if kind in _OF_VEHICLE:
        after = _middle(spot[2]) - _height(spot[2]) if spot else 0
        own = [x for x in labelled if _middle(x[0]) >= after]
        labelled = [
            (ln, m) for ln, m in own if not _issuers(lines, ln, ln.text[: m.end()])
        ]
    for ln, m in labelled:
        found = _address_at(lines, ln, ln.text[m.end() :])
        if found != NOT_FOUND:
            return found
    return _under_name(lines, spot) if spot else NOT_FOUND


def _under_name(lines: list[Line], spot: Spot) -> Found:
    """ "Name & Address" and "To," blocks: the lines under the name, when
    they end in a PIN code."""
    box = spot[2]
    parts = []
    # All in one box: "Ravi Naik, H No 12, Mapusa 403507".
    same = re.split(re.escape(spot[0]), box.text, maxsplit=1)
    if len(same) == 2 and same[1].strip(SEPARATORS + ","):
        parts = [same[1].strip(SEPARATORS + ",")]
        if _ends(parts[0]):
            return NOT_FOUND
    text, conf = _block(lines, box, parts)
    text = strip_care_of(text)
    return uncertain(text, conf or box.confidence) if _is_place(text) else NOT_FOUND


def _is_place(text: str | None) -> bool:
    return bool(text and _PIN.search(text))


# ---------- the date of birth and the gender ----------

# A line with a date label of its own: its date is not a date of birth.
_OTHER_DATE_LABEL = re.compile(
    r"(?i)issue|expir|valid|\bfrom\b|\bto\b|date\s*of(?!\s*birth)|"
    r"\b(bill|due|print|reading|payment|txn|application|regn?|registration)\b"
    r"[\s.]*(date|dt)"
)
_YEAR_LABEL = label_regex("Year of Birth", "YOB")
_GENDER_LABEL = label_regex("Gender", "Sex")


def _nearby(lines: list[Line], ln: Line) -> list[Line]:
    """The boxes to the right of a label and under it."""
    return [b for b in (_right_of(lines, ln), _under(lines, ln)) if b is not None]


def _first_date(text: str) -> str | None:
    dates = (v.clean_date(m.group(0)) for m in v.DATE_PATTERN.finditer(text))
    return next((d for d in dates if d), None)


def date_of_birth(lines: list[Line]) -> Found:
    """After the DOB label on its own line, or in the box beside or under
    it (flagged) unless that one carries another date label; else a year
    after "Year of Birth"/"YOB" (flagged)."""
    for ln in lines:
        m = DOB.search(ln.text)
        if not m:
            continue
        rest = ln.text[m.end() :]
        nxt = _OTHER_DATE_LABEL.search(rest)
        if nxt:
            rest = rest[: nxt.start()]
        found = _first_date(rest)
        if found:
            return formatted(found, ln.confidence)
        if rest.strip(SEPARATORS):
            continue
        for box in _nearby(lines, ln):
            if _OTHER_DATE_LABEL.search(box.text) or DOB.search(box.text):
                continue
            found = _first_date(box.text)
            if found:
                return uncertain(found, box.confidence)
    for ln in lines:
        m = _YEAR_LABEL.search(ln.text)
        if not m:
            continue
        rest = ln.text[m.end() :].strip(SEPARATORS)
        for text, conf in [
            (rest, ln.confidence),
            *((b.text.strip(), b.confidence) for b in _nearby(lines, ln)),
        ]:
            if re.match(r"(?:19|20)\d{2}\b", text):
                return uncertain(text[:4], conf)
    return NOT_FOUND


def gender(lines: list[Line]) -> Found:
    """'Gender: F' / 'Sex: M' first, else a printed gender word."""
    for ln in lines:
        m = _GENDER_LABEL.search(ln.text)
        if not m:
            continue
        rest = ln.text[m.end() :].strip(SEPARATORS)
        for text, conf in [
            (rest, ln.confidence),
            *((b.text, b.confidence) for b in _nearby(lines, ln)),
        ]:
            found = normalize_gender(next(iter(text.split()), ""))
            if found:
                return uncertain(found, conf)
    return gender_in(lines)


# ---------- numbers on a vehicle's papers ----------

_THEIRS = re.compile(
    r"(?i)agent|intermediary|broker|dealer|nominee|insurer|company|toll\s*free|"
    r"help|customer\s*care|claim|emergency|\bcent(?:re|er)\b|office|branch|"
    r"\bPOSP?\b|garage|workshop|surveyor"
)


def own_lines(lines: Iterable[Line]) -> list[Line]:
    """Without the lines about the agent, the dealer, the insurer or the
    test centre: their numbers are printed on a vehicle's papers more
    often than the owner's."""
    return [ln for ln in lines if not _THEIRS.search(ln.text)]
