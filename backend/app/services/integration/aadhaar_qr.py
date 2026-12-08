"""UIDAI Aadhaar Secure QR: turning the QR's number into the printed fields.

Format (UIDAI "Secure QR Code" specification; written here from the
published layout, no third-party Aadhaar library):

1. The QR holds a large base-10 integer. As big-endian bytes it is a gzip
   stream (leading zero bytes dropped).
2. The decompressed bytes are fields separated by byte 255, ISO-8859-1 text:
   - original codes: email/mobile indicator, reference id, name, date of
     birth, gender, care of, district, landmark, house, location, pin code,
     post office, state, street, sub-district, VTC;
   - V2 and later: the first field is the version ("V2", "V3", ...), the
     same fields follow, then the last 4 digits of the mobile number.
   After the text: the photo (JPEG 2000), for original codes the email/mobile
   hashes, and a 256-byte RSA signature at the very end.
3. The reference id starts with the last 4 digits of the Aadhaar number
   (then a timestamp). The full number is never in the QR.

The signature is NOT checked here (that needs UIDAI's public certificate):
values read from the QR are trusted for their content only, never as proof
that the card is genuine.
"""

import gzip
import re
import zlib
from dataclasses import dataclass

from app.services.integration.ocr_validators import clean_date

_FIELDS = (
    "indicator",
    "reference_id",
    "name",
    "dob",
    "gender",
    "care_of",
    "district",
    "landmark",
    "house",
    "location",
    "pincode",
    "post_office",
    "state",
    "street",
    "sub_district",
    "vtc",
)
# The care-of part ("D/O Ramesh Verma") is not part of the address: it is
# left out, so mapping the address to a customer does not carry it along.
_ADDRESS = (
    "house",
    "street",
    "landmark",
    "location",
    "vtc",
    "post_office",
    "sub_district",
    "district",
    "state",
    "pincode",
)
_VERSION = re.compile(rb"^V\d{1,2}$")
MAX_DIGITS = 12_000  # a version-40 QR holds at most 7089 digits
# Python refuses int(str) / str(int) beyond 4300 digits by default (a
# process-wide setting we do not touch: the worker runs tasks in threads),
# so long numbers are converted in chunks.
_CHUNK = 1000


class NotSecureQr(ValueError):
    """The number is not an Aadhaar Secure QR (fixed message only)."""


@dataclass(frozen=True)
class SecureQrData:
    version: str | None  # "V2", ... ; None for the original format
    name: str | None
    date_of_birth: str | None  # ISO YYYY-MM-DD
    gender: str | None
    address: str | None
    aadhaar_last4: str | None


def digits_to_int(digits: str) -> int:
    value = 0
    for start in range(0, len(digits), _CHUNK):
        chunk = digits[start : start + _CHUNK]
        value = value * 10 ** len(chunk) + int(chunk)
    return value


def int_to_digits(value: int) -> str:
    if value == 0:
        return "0"
    chunks = []
    base = 10**_CHUNK
    while value:
        value, rest = divmod(value, base)
        chunks.append(rest)
    head = str(chunks.pop())
    return head + "".join(str(c).zfill(_CHUNK) for c in reversed(chunks))


def decode(number_text: str) -> SecureQrData:
    """Decode the QR's text (a base-10 number). Raises NotSecureQr."""
    digits = number_text.strip()
    if not digits.isdigit() or len(digits) > MAX_DIGITS or len(digits) < 100:
        raise NotSecureQr("Not an Aadhaar Secure QR.")
    value = digits_to_int(digits)
    raw = value.to_bytes((value.bit_length() + 7) // 8, "big")
    try:
        data = gzip.decompress(raw)
    except (OSError, EOFError, zlib.error):
        raise NotSecureQr("Not an Aadhaar Secure QR.") from None
    if len(data) < 256 + 16:
        raise NotSecureQr("Not an Aadhaar Secure QR.")
    # The text fields come first; the photo and signature may contain 255
    # too, so only the first fields are taken.
    parts = data.split(b"\xff", len(_FIELDS) + 2)
    version = None
    if parts and _VERSION.match(parts[0]):
        version = parts.pop(0).decode("ascii")
    if len(parts) <= len(_FIELDS):
        raise NotSecureQr("Not an Aadhaar Secure QR.")
    text = {key: parts[i].decode("iso-8859-1").strip() for i, key in enumerate(_FIELDS)}
    if text["indicator"] not in ("0", "1", "2", "3"):
        raise NotSecureQr("Not an Aadhaar Secure QR.")
    ref = text["reference_id"]
    last4 = ref[:4] if len(ref) >= 4 and ref[:4].isdigit() else None
    address_parts: list[str] = []
    for key in _ADDRESS:
        part = " ".join(text[key].split())
        if part and part not in address_parts:
            address_parts.append(part)
    name = " ".join(text["name"].split()) or None
    return SecureQrData(
        version=version,
        name=name,
        date_of_birth=clean_date(text["dob"]),
        gender=text["gender"] or None,
        address=", ".join(address_parts) or None,
        aadhaar_last4=last4,
    )


def encode_for_tests(
    fields: dict[str, str],
    version: str | None = "V2",
    photo: bytes = b"\x00\x00\x00\x0cjP  fake-photo",
    signature: bytes = bytes(range(256)),
    mobile_last4: str = "0000",
) -> str:
    """Build a QR number in the published layout from FAKE data (tests only;
    the signature is a placeholder, not a real UIDAI signature)."""
    values = [fields.get(key, "") for key in _FIELDS]
    text = ([version] if version else []) + values
    if version:
        text.append(mobile_last4)
    body = b"\xff".join(v.encode("iso-8859-1") for v in text) + b"\xff"
    payload = body + photo + signature
    compressed = gzip.compress(payload, mtime=0)
    return int_to_digits(int.from_bytes(compressed, "big"))
