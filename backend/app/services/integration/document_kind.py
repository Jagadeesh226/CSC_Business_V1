"""Which document is this, and what does it say for the form? (client
request, 14 Dec 2026: fill a form from any document.)

Two forms are filled from a document read before its record exists:

- ``person``: the new-customer form (name, address, date of birth, gender,
  mobile, e-mail) from any document: Aadhaar, PAN, driving licence, voter
  ID, passport, passbook, bill, letter, any photo or PDF, and (owner, 25
  Dec 2026) the vehicle documents below, whose person is the owner.
- ``vehicle``: the add-vehicle form from a vehicle document: RC,
  insurance, PUC, permit, fitness certificate, tax receipt or a vehicle
  status screenshot.
- ``bill`` (owner, 27 Dec 2026): the contract account number of an
  electricity bill, to look the bill up (``electricity_reader``).

``classify`` names the document from its OCR text (keywords and number
formats, see ``SIGNS``); nothing is named unless the evidence reaches
``THRESHOLD``; on the customer form a vehicle document must also show that
it is about a vehicle (a medical "fitness certificate" is not one).
``read_form`` then reads the form's fields with that document's own reader
(the same readers as a normal upload), and with the person reader
(``ocr_fields.person_field``) for what the document's reader does not
cover. Unrecognised documents get the person reader only.
The readers' confidence rules hold: free text never above 0.79, nothing
guessed.

The OCR provider is told to read a form with a pseudo type code
(``form_code``): ``FORM:person``, ``FORM:vehicle``, or with the kind fixed,
``FORM:person:DRIVING_LICENCE``.

Nothing here logs; values never leave except as the return value.
"""

import re

from app.services.integration import electricity_reader
from app.services.integration import ocr_fields as f
from app.services.integration import ocr_validators as v
from app.services.integration.ocr_fields import NOT_FOUND, Found, Line

PERSON = "person"
VEHICLE = "vehicle"
BILL = "bill"
MODES = (PERSON, VEHICLE, BILL)

# Canonical codes (``ocr_fields.canonical_type``) each form can recognise.
SCREENSHOT = f.VEHICLE_STATUS
PERSON_KINDS = ("AADHAAR", "PAN", "DRIVING_LICENCE")
VEHICLE_PAPERS = ("RC", "INSURANCE_POLICY", "PUC", "PERMIT", "FITNESS", "TAX")
VEHICLE_KINDS = (SCREENSHOT, *VEHICLE_PAPERS)
ELECTRICITY_BILL = "ELECTRICITY_BILL"
BILL_KINDS = (ELECTRICITY_BILL,)

PERSON_FIELDS = (
    ("name", "Name"),
    ("address", "Address"),
    ("date_of_birth", "Date of birth"),
    ("gender", "Gender"),
    ("mobile", "Mobile number"),
    ("email", "Email"),
)
VEHICLE_FIELDS = (
    ("registration_number", "Registration number"),
    ("owner_name", "Owner name"),
    ("chassis_number", "Chassis number"),
    ("engine_number", "Engine number"),
    ("vehicle_class", "Vehicle class"),
    ("fuel_type", "Fuel type"),
    ("registration_date", "Registration date"),
    ("registering_authority", "Registering authority"),
    ("emission_norm", "Emission norm"),
    ("hypothecated", "Hypothecated"),
    ("vehicle_status", "Vehicle status"),
    ("fitness_valid_until", "Fitness valid until"),
    ("tax_valid_until", "Tax valid until"),
    ("insurance_valid_until", "Insurance valid until"),
    ("pucc_valid_until", "PUCC valid until"),
    ("permit_valid_until", "Permit valid until"),
    ("national_permit_valid_until", "National permit valid until"),
)
BILL_FIELDS = ((electricity_reader.KEY, "Contract account number"),)
FORM_FIELDS = {PERSON: PERSON_FIELDS, VEHICLE: VEHICLE_FIELDS, BILL: BILL_FIELDS}

THRESHOLD = 3
OTHER = "OTHER"  # a kind fixed by the caller: read with the generic reader


def _signs(*pairs: tuple[str, int]) -> list[tuple[re.Pattern, int]]:
    return [(re.compile(rf"(?i){pattern}"), weight) for pattern, weight in pairs]


# Keyword evidence per kind: each pattern counts once.
SIGNS: dict[str, list[tuple[re.Pattern, int]]] = {
    "AADHAAR": _signs(
        (r"\baadh?aa?r\b|आधार", 2),
        (r"unique\s*identification\s*authority|\buidai\b", 3),
        (r"\benrol?ment\s*(no|number|id)\b", 2),
        (r"\bVID\s*[:.]?\s*\d", 1),
        (r"government\s*of\s*india", 1),
    ),
    "PAN": _signs(
        (r"income\s*tax\s*department", 3),
        (r"permanent\s*account\s*number", 3),
    ),
    "DRIVING_LICENCE": _signs(
        (r"driving\s*licen[cs]e", 3),
        (r"\bD\.?\s?L\.?\s*(no|number)\b", 2),
        (r"\blicen[cs]e\s*(no|number)\b", 2),
        (r"\bCOV\b|class\s*of\s*vehicle|authorisation\s*to\s*drive", 1),
        (r"\b(NT|TR)\s*\)?\s*valid|valid\s*till\s*\(?(NT|TR)\b", 1),
    ),
    "RC": _signs(
        (r"registration\s*certificate|certificate\s*of\s*registration", 3),
        (r"\bform\s*23\b", 2),
        (r"owner'?s?\s*name|name\s*of\s*(the\s*)?(registered\s*)?owner", 1),
        (r"\bchass?is\b|\bch\.?\s*no\b", 1),
        (r"\bengine\b|\bmotor\s*no\b", 1),
        (r"\bregn\.?\s*(no|date|number)\b|date\s*of\s*registration", 1),
        (r"registration\s*mark", 1),
        (r"\bmaker'?s?\s*(name|class)\b|seating\s*capacity|unladen", 1),
    ),
    "INSURANCE_POLICY": _signs(
        (r"\binsurance\b", 2),
        (r"\bpolicy\s*(no|number)\b", 2),
        (r"certificate\s*of\s*insurance|cover\s*note|schedule\s*of\s*premium", 3),
        (r"\binsured\b|\bpremium\b|\bIDV\b", 1),
        (r"period\s*of\s*(insurance|cover)", 2),
    ),
    "PUC": _signs(
        (r"pollution\s*under\s*control", 4),
        (r"\bPUC{1,2}\b", 3),
        (r"\bemission\s*test|\bCO\s*\(?%|\bHC\b|\bppm\b|smoke\s*density", 1),
    ),
    "PERMIT": _signs(
        (r"\bpermit\s*(no|number|holder|type|valid)|\bnational\s*permit\b", 3),
        (r"\bpermit\b", 1),
        (r"stage\s*carriage|contract\s*carriage|goods\s*carriage|route\b", 1),
    ),
    "FITNESS": _signs(
        (r"certificate\s*of\s*fitness|fitness\s*certificate", 4),
        (r"\bform\s*38\b", 2),
        (r"\bfitness\b", 1),
        (r"inspect(ion|ed)", 1),
    ),
    "TAX": _signs(
        (r"tax\s*receipt|road\s*tax|motor\s*vehicles?\s*tax|tax\s*token", 4),
        (r"\btax\s*(paid|amount|period|mode)\b", 2),
        (r"\btax\b", 1),
    ),
}
# Kinds tried first when the evidence is equal.
ORDER = (
    SCREENSHOT,
    "AADHAAR",
    "PAN",
    "DRIVING_LICENCE",
    "PUC",
    "FITNESS",
    "PERMIT",
    "TAX",
    "INSURANCE_POLICY",
    "RC",
)


# On the customer form: is this vehicle document really about a vehicle?
# (There are GST registration certificates, medical fitness certificates,
# property tax receipts and life insurance policies too.)
_ABOUT_VEHICLE = re.compile(
    r"(?i)\bchass?is\b|\b(?:motor\s*)?vehicles?\b|\bengine\s*(?:no|number)\b|"
    r"\btwo[\s-]*wheeler\b|\bemission\b|\bch\.?\s*no\b|\bregn\.?\s*no\b|"
    r"\bregi?stration\s*(?:mark|no|number)\b|\btransport\s*dep|"
    r"\bpollution\b|\broad\s*tax\b|\bmotor\b"
)
_OWNER_LABEL = re.compile(r"(?i)owner")
_STARRED_NAME = re.compile(r"[A-Za-z]\*+|\*{2,}")
# Aadhaar needs one of these with a Verhoeff-valid number (or its QR).
_AADHAAR_CUE = re.compile(
    r"(?i)aadh?aa?r|\buidai\b|आधार|unique\s*identification|\bVID\b|enrol?ment"
)
# Numbers on these lines are never taken for an Aadhaar number.
_ACCOUNT_LINE = re.compile(
    r"(?i)account|\bA/?C\b|consumer|\bRR\b|\bK\s*No\b|customer\s*id|\bCIF\b|"
    r"policy|receipt|invoice"
)
# A PAN card's own cues; other income-tax papers print the PAN too.
_PAN_CARD_CUE = re.compile(
    r"(?i)permanent\s*account\s*number|income\s*tax\s*department"
)
_NOT_PAN_CARD = re.compile(
    r"(?i)acknowledg|\bITR\b|form\s*(no\.?\s*)?16|salary|pay\s*slip|"
    r"assessment\s*year|\bA\.?Y\.?\b|return\s*of\s*income|\bTDS\b|"
    r"\bTAN\b|deductor|employer"
)


def _screenshot_score(lines: list[Line]) -> int:
    """A vehicle status screenshot lists "... Valid UpTo" rows in one label
    column and stars the owner's name. Two such rows, or a starred owner
    row, are each strong evidence (a cropped screenshot shows only some
    rows)."""
    from app.services.integration.vehicle_status_reader import (
        DATE_KEYS,
        label_values,
    )

    found = label_values(lines)
    expiries = [k for k in DATE_KEYS if k in found and k != "registration_date"]
    return (6 if len(expiries) >= 2 else 0) + (6 if _starred_owner(lines) else 0)


def _starred_owner(lines: list[Line]) -> bool:
    for i, ln in enumerate(lines):
        if not _OWNER_LABEL.search(ln.text):
            continue
        same = _STARRED_NAME.search(ln.text)
        below = i + 1 < len(lines) and _STARRED_NAME.search(lines[i + 1].text)
        if same or below:
            return True
    return False


def scores(lines: list[Line], mode: str, qr=None) -> dict[str, int]:
    """Evidence per kind (for tests and for ``classify``)."""
    text = "\n".join(ln.text for ln in lines)
    kinds = VEHICLE_KINDS
    if mode == PERSON:
        # A vehicle app's screenshot (starred owner) is no paper to file
        # with a new customer, and has no name to give.
        about_vehicle = (
            _ABOUT_VEHICLE.search(text)
            and f.registration_number(lines) != NOT_FOUND
            and not _starred_owner(lines)
        )
        kinds = (*PERSON_KINDS, *(VEHICLE_PAPERS if about_vehicle else ()))
    out: dict[str, int] = {}
    for kind in kinds:
        if kind == SCREENSHOT:
            out[kind] = _screenshot_score(lines)
            continue
        out[kind] = sum(w for pattern, w in SIGNS[kind] if pattern.search(text))
    if mode == PERSON:
        valid, _failing = f._aadhaar_candidates(
            [ln for ln in lines if not _ACCOUNT_LINE.search(ln.text)]
        )
        if qr is not None:
            out["AADHAAR"] += 10  # the UIDAI Secure QR decoded
        elif valid and _AADHAAR_CUE.search(text):
            out["AADHAAR"] += 3  # a Verhoeff-valid number on an Aadhaar
        else:
            out["AADHAAR"] = 0  # an Aadhaar needs both (owner, 14 Dec 2026)
        pan = any(v.clean_pan(t) for t in f._PAN_TOKEN.findall(text.upper()))
        if pan and _PAN_CARD_CUE.search(text) and not _NOT_PAN_CARD.search(text):
            out["PAN"] += 2  # a number in the PAN format, on a PAN card
        else:
            out["PAN"] = 0
        if f._token_search(lines, v.clean_licence, None) != NOT_FOUND:
            out["DRIVING_LICENCE"] += 1
    return out


def classify(lines: list[Line], mode: str, qr=None) -> str | None:
    """The document's kind (a canonical type code), or None when nothing
    is clear enough."""
    found = scores(lines, mode, qr)
    best = max(found.values(), default=0)
    if best < THRESHOLD:
        return None
    for kind in ORDER:
        if found.get(kind) == best:
            return kind
    return None


# ---------- reading the form ----------

# What each identity document's own reader knows (Aadhaar: its QR and
# fixed layout; PAN: its unlabelled layout); the rest of the person form,
# and a licence's, is read by the generic person reader. PAN cards carry no address
# or gender.
_PERSON_OWN = {
    "AADHAAR": ("name", "address", "date_of_birth", "gender"),
    "PAN": ("name", "date_of_birth"),
}
_PERSON_SKIP = {"PAN": ("address", "gender")}

# Per vehicle document: form key -> the key its reader knows.
_VEHICLE_KEYS: dict[str | None, dict[str, str]] = {
    "RC": {
        "registration_number": "registration_number",
        "owner_name": "owner_name",
        "chassis_number": "chassis_number",
        "engine_number": "engine_number",
        "vehicle_class": "vehicle_class",
        "fuel_type": "fuel_type",
        "registration_date": "registration_date",
    },
    "INSURANCE_POLICY": {
        "registration_number": "registration_number",
        "chassis_number": "chassis_number",
        "engine_number": "engine_number",
        "insurance_valid_until": "valid_until",
    },
    "PUC": {
        "registration_number": "registration_number",
        "pucc_valid_until": "valid_until",
    },
    "PERMIT": {
        "registration_number": "registration_number",
        "chassis_number": "chassis_number",
        "permit_valid_until": "permit_valid_until",
        "national_permit_valid_until": "national_permit_valid_until",
    },
    "FITNESS": {
        "registration_number": "registration_number",
        "chassis_number": "chassis_number",
        "engine_number": "engine_number",
        "vehicle_class": "vehicle_class",
        "fitness_valid_until": "valid_until",
    },
    "TAX": {
        "registration_number": "registration_number",
        "chassis_number": "chassis_number",
        "tax_valid_until": "valid_until",
    },
    # The screenshot reader never returns the (starred) owner name.
    SCREENSHOT: {
        key: key
        for key, _label in VEHICLE_FIELDS
        if key not in ("owner_name", "chassis_number", "engine_number")
    },
    None: {"registration_number": "registration_number"},
}
_EMISSION = f.label_regex("Emission Norms", "Emission Norm", start=True)
# Only what looks like a norm is one: on the newer RC card the address is
# printed between "Emission Norms" and its value.
_NORM = re.compile(
    r"(?i)\b(?:BHARAT\s*(?:\(?TREM\)?\s*)?STAGE\s*-?\s*(?:[IVX]+|\d)(?:\s*\(?[AB]\)?)?|"
    r"(?:BS|EURO|CEV\s*STAGE)\s*-?\s*(?:[IVX]+|\d)(?:\s*\(?[AB]\)?)?)(?![A-Za-z0-9])"
)
_NORM_LOOKAHEAD = 5
_AUTHORITY = f.label_regex(
    "Registering Authority", "Registration Authority", "Regd. Authority", start=True
)


def _authority(text: str) -> bool:
    """An office's name, not the card's own number printed before it."""
    return any(len(w) >= 3 and w.isalpha() for w in re.split(r"[\s,()/.-]+", text))


def _emission_norm(lines: list[Line]) -> Found:
    found = f.after_label(
        lines,
        _EMISSION,
        accept=lambda s: _NORM.search(s) is not None,
        lookahead=_NORM_LOOKAHEAD,
    )
    if found is None:
        return NOT_FOUND
    norm = " ".join(_NORM.search(found[0]).group(0).upper().split())
    return f.uncertain(norm, found[1])


def _person_form(kind: str | None, lines, keys, qr) -> dict[str, Found]:
    own = [k for k in _PERSON_OWN.get(kind or "", ()) if k in keys]
    out: dict[str, Found] = {}
    if own:
        labels = dict(PERSON_FIELDS)
        out.update(f.read_fields(kind, lines, [(k, labels[k]) for k in own], qr))
    for key in keys:
        if key in out:
            continue
        if key in _PERSON_SKIP.get(kind or "", ()):
            out[key] = NOT_FOUND
        else:
            out[key] = f.person_field(lines, key, kind)
    return out


def _vehicle_form(kind: str | None, lines, keys, qr) -> dict[str, Found]:
    mapping = {k: r for k, r in _VEHICLE_KEYS.get(kind, {}).items() if k in keys}
    wanted = sorted(set(mapping.values()))
    read = (
        f.read_fields(f.vehicle_code(kind), lines, [(r, r) for r in wanted], qr)
        if wanted
        else {}
    )
    out = {
        key: read.get(mapping[key], NOT_FOUND) if key in mapping else NOT_FOUND
        for key in keys
    }
    if kind == "RC":
        if "emission_norm" in keys:
            out["emission_norm"] = _emission_norm(lines)
        if "registering_authority" in keys:
            found = f.after_label(lines, _AUTHORITY, accept=_authority)
            out["registering_authority"] = f.uncertain(*found) if found else NOT_FOUND
    return out


def read_form(
    kind: str | None,
    mode: str,
    lines: list[Line],
    specs: list[tuple[str, str]],
    qr=None,
) -> dict[str, Found]:
    """Every key in ``specs``: the form's own keys as described above; any
    other key (a catalogue type's own field, e.g. ``aadhaar_number``) with
    the document's normal reader. ``kind`` None (or "OTHER"): an
    unrecognised document."""
    if mode == BILL:
        found = electricity_reader.read_fields(lines, [key for key, _ in specs])
        return f.unmasked(found)
    if kind == OTHER:
        kind = None
    form_keys = {k for k, _ in FORM_FIELDS[mode]}
    keys = [k for k, _ in specs if k in form_keys]
    other = [(k, label) for k, label in specs if k not in form_keys]
    if mode == PERSON:
        found = _person_form(kind, lines, keys, qr)
        if kind in VEHICLE_PAPERS:
            # What the vehicle's own reading needs once it is attached.
            vehicle = [k for k, _ in other if k in _VEHICLE_KEYS[kind]]
            found.update(_vehicle_form(kind, lines, vehicle, qr))
            other = [(k, label) for k, label in other if k not in found]
    else:
        found = _vehicle_form(kind, lines, keys, qr)
    if other:
        found.update(f.read_fields(f.vehicle_code(kind) or "", lines, other, qr))
    return f.unmasked({key: found.get(key, NOT_FOUND) for key, _ in specs})


# ---------- the provider's pseudo type code ----------

FORM_PREFIX = "FORM:"


def form_code(mode: str, kind: str | None = None) -> str:
    return f"{FORM_PREFIX}{mode}" + (f":{kind}" if kind else "")


def parse_form_code(code: str | None) -> tuple[str, str | None] | None:
    """'FORM:person' -> ('person', None) (to be classified);
    'FORM:vehicle:RC' -> ('vehicle', 'RC'); 'FORM:person:OTHER' -> the
    generic reader, no classification; anything else -> None."""
    if not code or not code.startswith(FORM_PREFIX):
        return None
    parts = code[len(FORM_PREFIX) :].split(":", 1)
    if parts[0] not in MODES:
        return None
    kind = parts[1] if len(parts) > 1 and parts[1] else None
    if kind is not None and kind not in (
        *PERSON_KINDS,
        *VEHICLE_KINDS,
        *BILL_KINDS,
        OTHER,
    ):
        return None
    return parts[0], kind


def lines_from_text(text: str, confidence: float = 0.95) -> list[Line]:
    """Plain text as reader input, one box per line, each on its own row;
    for the fake provider and tests."""
    rows = [t.strip() for t in text.splitlines() if t.strip()]
    return [
        Line(t, confidence, 30, 100 + 50 * i, 30 + 14 * len(t), 130 + 50 * i)
        for i, t in enumerate(rows)
    ]
