"""The ``local`` OCR provider: everything runs on this machine, on the CPU.

- Engine: PaddleOCR models (PP-OCRv6 small detection and recognition) run
  by RapidOCR on ONNX Runtime. The model files ship inside the ``rapidocr``
  wheel (locked with its hash in uv.lock); this module points RapidOCR at
  them explicitly and checks their SHA-256 before loading, so nothing is
  ever downloaded. Loaded once per worker process, on first use.
- English only: the recogniser can read several scripts. Every line is
  NFKC-normalised (full-width letters become ASCII), Greek and Cyrillic
  look-alike letters are mapped to Latin, and the rest is reduced to
  printable ASCII. Lines that are mostly another script (e.g. the Hindi
  lines on an Aadhaar card) are dropped; a line that still loses a letter
  or digit keeps its text but its confidence is capped below the review
  threshold.
- Aadhaar: the UIDAI Secure QR is read first (zxing-cpp finds it; we
  decode it ourselves in ``aadhaar_qr``); the printed text fills the rest.
- PDFs: pages are rendered with pdfium; only the first ``PDF_PAGES`` pages
  are read (cards are 1-2 pages), and a PDF over the upload limit of
  ``MAX_PDF_PAGES`` is refused.
  PDFium bounds the rendered page size but not the decoding of an image
  embedded in the PDF: a hostile PDF (within the 10 MB upload limit) can
  still use a lot of memory while rendering. The worker container's memory
  limit is the backstop for that.
- Images: PNG or JPEG only, at most ``MAX_PIXELS``; transparent images are
  put on white; EXIF rotation applied; scaled so the long side is
  1200-2000 px; when the text reads poorly the page is tried at 90/180/270
  degrees and the best reading kept.

One OCR run at a time per process (``_extract_lock``): the worker abandons
a timed-out task thread, and PDFium is not thread-safe, so the next run
waits (within its own deadline) until the abandoned one has finished.

Timeouts: the deadline is checked before every page, orientation and QR
step (one engine pass takes well under a second at this size), and
``OcrTemporaryError`` is raised when it has passed.

Nothing here logs. Exceptions carry fixed messages only; document text and
values never appear in logs, task results or errors.
"""

import hashlib
import io
import math
import statistics
import threading
import time
import unicodedata
from dataclasses import dataclass
from pathlib import Path

from app.services.integration import aadhaar_qr, document_kind
from app.services.integration import ocr_validators as v
from app.services.integration.ocr import (
    ExtractedField,
    FieldSpec,
    OcrOutput,
    OcrTemporaryError,
    OcrUnsupportedError,
)
from app.services.integration.ocr_fields import (
    FAILED_CHECK,
    MISMATCH,
    UNCERTAIN,
    Line,
    canonical_type,
    normalize_gender,
    read_fields,
    reading_order,
)

PDF_PAGES = 3  # pages read from a PDF; documented for the owner
MAX_PDF_PAGES = 20  # same as the upload limit (file_validation)
# Refuse bigger images before decoding them. 25 MP still takes a 24 MP
# phone photo; a 200 dpi A4 page is about 3.7 MP.
MAX_PIXELS = 25_000_000
QR_SCAN_SIDE = 3000  # the QR is looked for on a copy at most this big first
LONG_SIDE_MIN = 1200
LONG_SIDE_MAX = 2000
PDF_DPI = 200
GOOD_CONFIDENCE = 0.85  # below this (or mostly vertical text): try rotations

# The files bundled in the rapidocr wheel, with their published SHA-256
# (rapidocr/default_models.yaml). A changed file is refused.
MODELS = {
    "det": (
        "PP-OCRv6_det_small.onnx",
        "090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f",
    ),
    "rec": (
        "PP-OCRv6_rec_small.onnx",
        "6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884",
    ),
}

UNREADABLE = "The file is not a readable image or PDF."
TOO_MANY_PAGES = "The PDF has too many pages."
ENGINE_FAILED = "The OCR engine could not be started."
TIMED_OUT = "OCR took too long."

_engine = None
_engine_lock = threading.Lock()
_extract_lock = threading.Lock()


def model_dir() -> Path:
    import rapidocr

    return Path(rapidocr.__file__).resolve().parent / "models"


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def verify_models() -> dict[str, str]:
    """Paths of the bundled model files after checking their SHA-256.
    Also run while building the Docker image."""
    root = model_dir()
    paths = {}
    for task, (name, sha) in MODELS.items():
        path = root / name
        if not path.is_file() or _sha256(path) != sha:
            raise OcrTemporaryError(ENGINE_FAILED)
        paths[task] = str(path)
    return paths


def get_engine():
    """The RapidOCR engine, loaded once per process. Engine problems raise
    OcrTemporaryError (fixed message)."""
    global _engine
    if _engine is not None:
        return _engine
    with _engine_lock:
        if _engine is not None:
            return _engine
        try:
            import onnxruntime
            from rapidocr import RapidOCR

            # ONNX Runtime's usage telemetry: off (nothing leaves this machine).
            onnxruntime.disable_telemetry_events()

            paths = verify_models()
            engine = RapidOCR(
                params={
                    "Global.log_level": "critical",
                    # Orientation is handled here (whole page), not per line.
                    "Global.use_cls": False,
                    "Global.max_side_len": LONG_SIDE_MAX,
                    # 0.4 (default 0.5) also finds text crossed by a pale
                    # watermark, as on the trial's sample cards.
                    "Det.box_thresh": 0.4,
                    "Det.model_path": paths["det"],
                    "Rec.model_path": paths["rec"],
                }
            )
            # Load both models now, so a broken install fails here, once.
            # (Private RapidOCR methods: uv.lock pins 3.10.1, and the engine
            # tests fail with ENGINE_FAILED if an upgrade removes them.)
            engine._load_det_model()
            engine._load_rec_model()
        except OcrTemporaryError:
            raise
        except Exception:  # noqa: BLE001 - any engine problem: fixed message
            raise OcrTemporaryError(ENGINE_FAILED) from None
        _engine = engine
        return _engine


def _check(deadline: float) -> None:
    if time.monotonic() > deadline:
        raise OcrTemporaryError(TIMED_OUT)


# --- loading --------------------------------------------------------------


def load_pages(data: bytes, content_type: str):
    """PIL RGB images, one per page read. Unreadable -> OcrUnsupportedError."""
    from PIL import Image, ImageOps

    if content_type == "application/pdf" or data[:5] == b"%PDF-":
        return _pdf_pages(data)
    try:
        image = Image.open(io.BytesIO(data), formats=["PNG", "JPEG"])
        width, height = image.size
        if width * height > MAX_PIXELS or min(width, height) < 16:
            raise ValueError
        image.load()
        image = ImageOps.exif_transpose(image)
        return [on_white(image)]
    except Exception:  # noqa: BLE001 - Pillow raises many types; fixed message
        raise OcrUnsupportedError(UNREADABLE) from None


def read_pages(data: bytes, content_type: str, timeout_seconds: float):
    """``load_pages`` for callers outside an OCR run: PDFium is not
    thread-safe, so it waits its turn like one."""
    if not _extract_lock.acquire(timeout=max(1.0, timeout_seconds)):
        raise OcrTemporaryError(TIMED_OUT)
    try:
        return load_pages(data, content_type)
    finally:
        _extract_lock.release()


def on_white(image):
    """RGB; transparent parts become white (not black)."""
    from PIL import Image

    if image.mode in ("RGBA", "LA", "PA") or (
        image.mode == "P" and "transparency" in image.info
    ):
        rgba = image.convert("RGBA")
        background = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        return Image.alpha_composite(background, rgba).convert("RGB")
    return image.convert("RGB")


def _pdf_pages(data: bytes):
    import pypdfium2

    try:
        pdf = pypdfium2.PdfDocument(data)
    except Exception:  # noqa: BLE001 - pdfium errors; fixed message
        # Also password-protected PDFs (e.g. a downloaded e-Aadhaar).
        raise OcrUnsupportedError(UNREADABLE) from None
    try:
        if len(pdf) == 0:
            raise OcrUnsupportedError(UNREADABLE)
        if len(pdf) > MAX_PDF_PAGES:
            raise OcrUnsupportedError(TOO_MANY_PAGES)
        pages = []
        for index in range(min(len(pdf), PDF_PAGES)):
            page = pdf[index]
            try:
                width, height = page.get_size()
                scale = min(PDF_DPI / 72, 3000 / max(width, height, 1))
                pages.append(page.render(scale=scale).to_pil().convert("RGB"))
            finally:
                page.close()
        return pages
    except OcrUnsupportedError:
        raise
    except Exception:  # noqa: BLE001 - a broken page; fixed message
        raise OcrUnsupportedError(UNREADABLE) from None
    finally:
        pdf.close()


# Levels: every channel value at or above PALE becomes white. Pale ink (a
# light watermark or background tint) then stops hiding the text over it.
# It also erases faded print (thermal PUC slips, light photocopies), so it
# is only a second pass (see ``LocalOcrProvider._extract``): the plain
# reading always comes first and its values always win.
PALE = 200
_LEVELS = [min(255, round(v * 255 / PALE)) for v in range(256)]


def lift_pale_ink(image):
    return image.point(_LEVELS * len(image.getbands()))


def prepare(image):
    """Scale so the long side is between LONG_SIDE_MIN and LONG_SIDE_MAX."""
    from PIL import Image

    long_side = max(image.size)
    factor = 1.0
    if long_side < LONG_SIDE_MIN:
        factor = LONG_SIDE_MIN / long_side
    elif long_side > LONG_SIDE_MAX:
        factor = LONG_SIDE_MAX / long_side
    if factor != 1.0:
        size = (
            max(1, round(image.width * factor)),
            max(1, round(image.height * factor)),
        )
        image = image.resize(size, Image.Resampling.LANCZOS)
    return image


# --- text -----------------------------------------------------------------


# Greek and Cyrillic letters that look exactly like Latin ones.
_LOOK_ALIKES = str.maketrans(
    "ΑΒΕΖΗΙΚΜΝΟΡΤΥΧοικνρυАВЕКМНОРСТУХаеорсухіјѕІЈЅ",
    "ABEZHIKMNOPTYXoikvpuABEKMHOPCTYXaeopcyxijsIJS",
)


def english(text: str) -> tuple[str, bool] | None:
    """(printable ASCII text, lost) or None when the line is mostly another
    script. ``lost``: a letter or digit was dropped (the caller then caps
    the line's confidence)."""
    text = unicodedata.normalize("NFKC", text).translate(_LOOK_ALIKES)
    kept = "".join(ch for ch in text if 32 <= ord(ch) < 127)
    letters = sum(ch.isalnum() for ch in text)
    kept_letters = sum(ch.isalnum() for ch in kept)
    if not kept.strip() or (letters and kept_letters < letters / 2):
        return None
    return " ".join(kept.split()), kept_letters < letters


@dataclass(frozen=True)
class PageReading:
    lines: list[Line]
    vertical: int

    @property
    def score(self) -> float:
        """How well this orientation reads: confident characters on
        horizontal lines."""
        return sum(ln.confidence * len(ln.text) for ln in self.lines)

    @property
    def confidence(self) -> float:
        chars = sum(len(ln.text) for ln in self.lines)
        return self.score / chars if chars else 0.0


STRAIGHT = 0.3  # degrees: below this the boxes are used as found
MAX_TILT = 20.0


def page_tilt(boxes) -> float:
    """How many degrees the page's text runs downhill: the median over the
    boxes long enough to tell. A phone photo is never quite straight, and
    two or three degrees are enough to put a label and its value on
    different rows."""
    angles = []
    for (x0, y0), (x1, y1), _, (x3, y3) in boxes:
        width, height = math.hypot(x1 - x0, y1 - y0), math.hypot(x3 - x0, y3 - y0)
        if width > 4 * height:
            angles.append(math.degrees(math.atan2(y1 - y0, x1 - x0)))
    if not angles:
        return 0.0
    tilt = statistics.median(angles)
    return tilt if STRAIGHT < abs(tilt) <= MAX_TILT else 0.0


def straight_box(box, tilt: float) -> tuple[float, float, float, float]:
    """(x0, y0, x1, y1) of a text box with the page's tilt taken out."""
    if tilt:
        cos, sin = math.cos(math.radians(tilt)), math.sin(math.radians(tilt))
        box = [(x * cos + y * sin, y * cos - x * sin) for x, y in box]
    xs, ys = [p[0] for p in box], [p[1] for p in box]
    return min(xs), min(ys), max(xs), max(ys)


def read_page(image) -> PageReading:
    import numpy as np

    result = get_engine()(np.ascontiguousarray(np.asarray(image)[:, :, ::-1]))
    lines: list[Line] = []
    vertical = 0
    found = result.boxes if result.boxes is not None else []
    boxes = [[(float(p[0]), float(p[1])) for p in box] for box in found]
    tilt = page_tilt(boxes)
    for box, text, score in zip(boxes, result.txts or (), result.scores or ()):
        x0, y0, x1, y1 = straight_box(box, tilt)
        width, height = x1 - x0, y1 - y0
        if height > width * 1.5 and len(text) > 2:
            vertical += 1
            continue
        clean = english(text)
        if clean:
            kept, lost = clean
            confidence = min(float(score), UNCERTAIN) if lost else float(score)
            lines.append(Line(kept, confidence, x0, y0, x1, y1))
    return PageReading(reading_order(lines), vertical)


def read_oriented(image, deadline: float) -> tuple[PageReading, int]:
    """(reading, angle). Read upright first; try the other three turns only
    when that reads poorly or the text runs vertically. Deterministic: ties
    keep the earlier angle."""
    best, best_angle = read_page(image), 0
    if (
        best.lines
        and best.confidence >= GOOD_CONFIDENCE
        and best.vertical <= len(best.lines)
    ):
        return best, 0
    for angle in (90, 180, 270):
        _check(deadline)
        reading = read_page(image.rotate(angle, expand=True))
        if reading.score > best.score:
            best, best_angle = reading, angle
    return best, best_angle


PALE_SHARE = 0.02  # pages with more pale ink than this get a second pass


def pale_share(image) -> float:
    """The share of pixels in the pale range the levels step whitens (a
    watermark, a tint, faded print; clean cards are well below 1%)."""
    histogram = image.convert("L").histogram()
    return sum(histogram[PALE:246]) / max(1, sum(histogram))


def is_no_pan(key: str, confidence: float | None) -> bool:
    """A number at the PAN's place that is not in a PAN's form: shown to
    staff, but any PAN found in the second pass is better."""
    return key == "pan_number" and (confidence or 0) <= FAILED_CHECK


def needs_second_pass(found: dict, readings: list[PageReading], images) -> bool:
    """A field is missing (or a PAN is none), a page reads poorly, or a page
    has pale ink that may hide text."""
    return (
        any(v is None or is_no_pan(key, conf) for key, (v, conf) in found.items())
        or any(not r.lines or r.confidence < GOOD_CONFIDENCE for r in readings)
        or any(pale_share(image) > PALE_SHARE for image in images)
    )


def _norm(value: str) -> str:
    return " ".join(value.split()).casefold()


def merge_readings(plain: dict, lifted: dict) -> dict:
    """Per field, the plain reading wins: its value is never lost or
    replaced by a different one. The pale-ink pass only fills a field the
    plain reading missed, or extends a plain value it fully contains (text
    the plain reading lost under a watermark). An extended value may be a
    different value (an amount 50.00 read as 150.00), so it is flagged:
    the lower confidence, capped at UNCERTAIN."""
    merged = {}
    for key, (value, confidence) in plain.items():
        other, other_conf = lifted.get(key, (None, None))
        if value is None:
            merged[key] = (other, other_conf)
        elif is_no_pan(key, confidence) and not is_no_pan(key, other_conf):
            merged[key] = (other, round(min(other_conf, UNCERTAIN), 3))
        elif (
            other is not None
            and _norm(value) != _norm(other)
            and _norm(value) in _norm(other)
        ):
            merged[key] = (other, round(min(confidence, other_conf, UNCERTAIN), 3))
        else:
            merged[key] = (value, confidence)
    return merged


QR_KEYS = ("name", "date_of_birth", "address", "gender")


def cap_qr_on_mismatch(found: dict, qr) -> dict:
    """After merging the two passes: if the merged printed number is a valid
    Aadhaar number that is not the QR's, the QR may belong to someone else
    (two cards on one page), so every value taken from the QR is flagged.
    Each pass checks this on its own lines; this checks the merged result."""
    if qr is None or not qr.aadhaar_last4:
        return found
    number = found.get("aadhaar_number", (None, None))[0]
    digits = "".join(ch for ch in number if ch.isdigit()) if number else ""
    clean = v.clean_aadhaar(digits) if digits else None
    if not clean or clean[-4:] == qr.aadhaar_last4:
        return found
    out = dict(found)
    for key in QR_KEYS:
        value, confidence = out.get(key, (None, None))
        from_qr = getattr(qr, key, None)
        if key == "gender":
            from_qr = normalize_gender(from_qr)
        if value is not None and value == from_qr:
            out[key] = (value, round(min(confidence, MISMATCH), 3))
    return out


def _qr_candidates(image):
    """The page at most QR_SCAN_SIDE px first, then full size if larger."""
    from PIL import Image

    long_side = max(image.size)
    if long_side <= QR_SCAN_SIDE:
        yield image
        return
    factor = QR_SCAN_SIDE / long_side
    size = (max(1, round(image.width * factor)), max(1, round(image.height * factor)))
    yield image.resize(size, Image.Resampling.LANCZOS)
    yield image


def _read_qr(image):
    import zxingcpp

    try:
        codes = zxingcpp.read_barcodes(image, formats=zxingcpp.BarcodeFormat.QRCode)
    except Exception:  # noqa: BLE001 - no QR found: use the text
        return None
    for code in codes:
        text = code.text or ""
        if not text.isdigit():
            continue
        try:
            return aadhaar_qr.decode(text)
        except Exception:  # noqa: BLE001, S112 - any QR problem: use the text
            continue
    return None


def find_secure_qr(images, deadline: float):
    """The first Aadhaar Secure QR found on the pages, decoded, or None.
    A QR that cannot be decoded never costs the printed fields."""
    for image in images:
        for candidate in _qr_candidates(image):
            _check(deadline)
            found = _read_qr(candidate)
            if found is not None:
                return found
    return None


class LocalOcrProvider:
    name = "local"
    # The last number: the field rules (``ocr_fields``, ``person_reader``).
    # Raise it when they read better: documents still waiting for their
    # check are then read again (``ocr_handler.renew_old_readings``).
    version = "rapidocr-3.10/pp-ocrv6-small/2"

    def extract(
        self,
        data: bytes,
        content_type: str,
        fields: list[FieldSpec],
        timeout_seconds: float = 60,
        document_type_code: str | None = None,
    ) -> OcrOutput:
        timeout = max(1.0, float(timeout_seconds))
        deadline = time.monotonic() + timeout
        if not _extract_lock.acquire(timeout=timeout):
            raise OcrTemporaryError(TIMED_OUT)
        try:
            return self._extract(
                data, content_type, fields, deadline, document_type_code
            )
        finally:
            _extract_lock.release()

    def _extract(self, data, content_type, fields, deadline, document_type_code):
        _check(deadline)
        pages = load_pages(data, content_type)
        get_engine()
        _check(deadline)

        form = document_kind.parse_form_code(document_type_code)
        code = None if form else canonical_type(document_type_code)
        # A form read of a person's document may be an Aadhaar: its QR is
        # the best evidence and the best reading.
        wants_qr = code == "AADHAAR" or (
            form is not None
            and form[0] == document_kind.PERSON
            and form[1] in (None, "AADHAAR")
        )
        qr = find_secure_qr(pages, deadline) if wants_qr else None

        specs = [(f.key, f.label) for f in fields]
        prepared = []
        readings: list[PageReading] = []
        for page in pages:
            _check(deadline)
            image = prepare(page)
            reading, angle = read_oriented(image, deadline)
            prepared.append(image.rotate(angle, expand=True) if angle else image)
            readings.append(reading)
        del pages
        lines = [ln for r in readings for ln in r.lines]
        texts = ["\n".join(ln.text for ln in r.lines) for r in readings]
        detected = None
        if form is not None:
            mode, kind = form
            detected = kind or document_kind.classify(lines, mode, qr)

            def reader(found_lines):
                return document_kind.read_form(detected, mode, found_lines, specs, qr)

        else:

            def reader(found_lines):
                return read_fields(code, found_lines, specs, qr)

        found = reader(lines)

        if needs_second_pass(found, readings, prepared):
            # Second pass with pale ink lifted (e.g. text under a light
            # watermark), on the orientation already found.
            lifted_lines: list[Line] = []
            for image in prepared:
                _check(deadline)
                lifted_lines.extend(read_page(lift_pale_ink(image)).lines)
            lifted = reader(lifted_lines)
            found = cap_qr_on_mismatch(merge_readings(found, lifted), qr)
            if not any(texts):
                texts = ["\n".join(ln.text for ln in lifted_lines)]
        del prepared
        return OcrOutput(
            provider=self.name,
            provider_version=self.version,
            raw_text="\n\n".join(t for t in texts if t),
            fields={
                key: ExtractedField(value=value, confidence=confidence)
                for key, (value, confidence) in found.items()
            },
            detected_type=None if detected == document_kind.OTHER else detected,
        )
