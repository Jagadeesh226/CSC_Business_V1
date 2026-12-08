"""Measure the local OCR engine on the owner's own documents, on their own
machine (``python -m app.cli ocr-accuracy``).

Privacy: it prints only counts and match rates per field. It never prints
a value, a piece of text or a file name, and it writes no files.
"""

import csv
import re
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from app.services.integration.ocr_validators import clean_date

CSV_HELP = """\
expected.csv format (UTF-8, first row is the header):

  file,name,date_of_birth,aadhaar_number,address
  card01.jpg,Ravi Kumar,1990-01-31,2345 6789 0124,"12, MG Road, Bengaluru 560001"
  card02.pdf,Asha Verma,,,

- "file": a file name inside the folder (.jpg, .jpeg, .png or .pdf).
- Every other column is an OCR field key of the document type (for
  AADHAAR: name, date_of_birth, aadhaar_number, address; for PAN: name,
  father_name, date_of_birth, pan_number; RC: registration_number,
  owner_name, chassis_number, engine_number; DRIVING_LICENCE: name,
  licence_number, valid_until; INSURANCE_POLICY: policy_number,
  valid_until; PUC: valid_until; ADDRESS_PROOF: name, address; BILL:
  consumer_number, amount).
- Leave a cell empty when the document does not show that field; the
  tool then counts whether OCR correctly found nothing.
- Dates may be written as YYYY-MM-DD or DD/MM/YYYY. Letters are compared
  without case; spaces and punctuation are ignored for numbers; names
  and addresses are compared with spaces collapsed.

Only counts and percentages are printed: never values, text or file names.
Nothing is written to disk."""

CONTENT_TYPES = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
}
LOW_CONFIDENCE = 0.80


def _words(value: str) -> str:
    return " ".join(re.sub(r"[,.;:]", " ", value).casefold().split())


def _alnum(value: str) -> str:
    return re.sub(r"[^0-9a-z]", "", value.casefold())


def _date(value: str) -> str:
    return clean_date(value) or value.strip()


def _amount(value: str) -> str:
    try:
        return f"{float(value.replace(',', '')):.2f}"
    except ValueError:
        return value.strip()


def normaliser(key: str) -> Callable[[str], str]:
    if "date" in key or key.startswith("valid"):
        return _date
    if key == "amount" or key.endswith("_amount"):
        return _amount
    if key.endswith(("_number", "_no")):
        return _alnum
    return _words


@dataclass
class FieldStats:
    expected: int = 0  # documents where the field is shown
    correct: int = 0
    wrong: int = 0
    missed: int = 0  # shown, OCR found nothing
    extra: int = 0  # not shown, OCR returned something
    absent_ok: int = 0  # not shown, OCR found nothing
    flagged: int = 0  # values returned with confidence below the threshold
    correct_unflagged: int = 0
    wrong_unflagged: int = 0  # the dangerous case: confidently wrong


@dataclass
class Report:
    documents: int = 0
    unreadable: int = 0  # could not be read: counted as a failure per field
    skipped: int = 0  # missing, or not .jpg/.png/.pdf: not counted
    seconds: float = 0.0
    fields: dict[str, FieldStats] = field(default_factory=dict)


def load_expected(folder: Path, csv_path: Path) -> tuple[list[str], list[dict]]:
    with csv_path.open(newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        header = [h.strip() for h in (reader.fieldnames or [])]
        if "file" not in header or len(header) < 2:
            raise ValueError("The CSV needs a 'file' column and at least one field.")
        keys = [h for h in header if h != "file"]
        for key in keys:
            if not re.fullmatch(r"[a-z][a-z0-9_]{0,49}", key):
                raise ValueError("A CSV column is not a valid field key.")
        rows = []
        for row in reader:
            row = {(k or "").strip(): (v or "").strip() for k, v in row.items()}
            if row.get("file"):
                rows.append(row)
    return keys, rows


def check(folder: Path, rows: list[dict]) -> tuple[int, int, int]:
    """(rows, files found, unsupported or missing)."""
    found = bad = 0
    for row in rows:
        path = folder / row["file"]
        if path.is_file() and path.suffix.lower() in CONTENT_TYPES:
            found += 1
        else:
            bad += 1
    return len(rows), found, bad


def measure(
    folder: Path, type_code: str, keys: list[str], rows: list[dict], provider
) -> Report:
    from app.services.integration.ocr import FieldSpec

    specs = [FieldSpec(k, k.replace("_", " ").capitalize()) for k in keys]
    report = Report(fields={k: FieldStats() for k in keys})
    for row in rows:
        path = folder / row["file"]
        content_type = CONTENT_TYPES.get(path.suffix.lower())
        if not path.is_file() or content_type is None:
            report.skipped += 1
            continue
        start = time.monotonic()
        try:
            output = provider.extract(
                path.read_bytes(),
                content_type,
                specs,
                timeout_seconds=170,
                document_type_code=type_code,
            )
        except Exception:  # noqa: BLE001 - any failure counts; message not shown
            # An unreadable file is a failure for every field it shows.
            report.unreadable += 1
            for key in keys:
                if row.get(key):
                    report.fields[key].expected += 1
                    report.fields[key].missed += 1
            continue
        report.seconds += time.monotonic() - start
        report.documents += 1
        for key in keys:
            stats = report.fields[key]
            norm = normaliser(key)
            expected = row.get(key) or ""
            got = output.fields.get(key)
            value = got.value if got else None
            flagged = value is not None and (
                got.confidence is None or got.confidence < LOW_CONFIDENCE
            )
            stats.flagged += flagged
            if not expected:
                if value is None:
                    stats.absent_ok += 1
                else:
                    stats.extra += 1
                continue
            stats.expected += 1
            if value is None:
                stats.missed += 1
            elif norm(value) == norm(expected):
                stats.correct += 1
                stats.correct_unflagged += not flagged
            else:
                stats.wrong += 1
                stats.wrong_unflagged += not flagged
    return report


def _pct(part: int, whole: int) -> str:
    return f"{100 * part / whole:5.1f}%" if whole else "    -"


def format_report(type_code: str, report: Report) -> str:
    lines = [
        (
            f"OCR accuracy for {type_code}: {report.documents} document(s) read, "
            f"{report.unreadable} unreadable (counted as missed), "
            f"{report.skipped} skipped (missing or not .jpg/.png/.pdf)."
        ),
    ]
    if report.documents:
        lines.append(
            f"Average time per document: {report.seconds / report.documents:.2f} s"
        )
    lines.append("")
    lines.append(
        f"{'field':<22}{'shown':>6}{'correct':>9}{'rate':>8}{'wrong':>7}"
        f"{'missed':>8}{'extra':>7}{'flagged':>9}{'wrong+unflagged':>17}"
    )
    for key, s in report.fields.items():
        lines.append(
            f"{key[:21]:<22}{s.expected:>6}{s.correct:>9}{_pct(s.correct, s.expected):>8}"
            f"{s.wrong:>7}{s.missed:>8}{s.extra:>7}{s.flagged:>9}{s.wrong_unflagged:>17}"
        )
    lines.append("")
    lines.append(
        "shown: documents where the CSV has a value. extra: OCR returned a value "
        "the CSV leaves empty. flagged: values below the review threshold "
        f"({LOW_CONFIDENCE:.2f}). wrong+unflagged: wrong values NOT flagged "
        "(the ones a reviewer could miss; should be 0)."
    )
    return "\n".join(lines)
