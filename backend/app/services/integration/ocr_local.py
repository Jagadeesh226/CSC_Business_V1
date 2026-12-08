"""The ``local`` OCR provider: everything runs on this machine, on the CPU.

- Engine: PaddleOCR models (PP-OCRv6 small detection and recognition) run
  by RapidOCR on ONNX Runtime. The model files ship inside the ``rapidocr``
  wheel (locked with its hash in uv.lock); this module points RapidOCR at
  them explicitly and checks their SHA-256 before loading, so nothing is
  ever downloaded. Loaded once per worker process, on first use.
- English only: the recogniser can read several scripts, so every line is
  reduced to printable ASCII and lines that are mostly another script
  (e.g. the Hindi lines on an Aadhaar card) are dropped.
- Aadhaar: the UIDAI Secure QR is read first (zxing-cpp finds it; we
  decode it ourselves in ``aadhaar_qr``); the printed text fills the rest.
- PDFs: pages are rendered with pdfium; only the first ``PDF_PAGES`` pages
  are read (cards are 1-2 pages), and a PDF over the upload limit of
  ``MAX_PDF_PAGES`` is refused.
- Images: EXIF rotation applied, scaled so the long side is 1200-2000 px;
  when the text reads poorly the page is tried at 90/180/270 degrees and
  the best reading kept.

Timeouts: the deadline is checked before every page, orientation and QR
step (one engine pass takes well under a second at this size), and
``OcrTemporaryError`` is raised when it has passed.

Nothing here logs. Exceptions carry fixed messages only; document text and
values never appear in logs, task results or errors.
"""

import hashlib
import io
import threading
import time
from dataclasses import dataclass
from pathlib import Path

from app.services.integration import aadhaar_qr
from app.services.integration.ocr import (
    ExtractedField,
    FieldSpec,
    OcrOutput,
    OcrTemporaryError,
    OcrUnsupportedError,
)
from app.services.integration.ocr_fields import Line, read_fields, reading_order

PDF_PAGES = 3  # pages read from a PDF; documented for the owner
MAX_PDF_PAGES = 20  # same as the upload limit (file_validation)
MAX_PIXELS = 50_000_000  # refuse bigger images before decoding them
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
                    "Det.model_path": paths["det"],
                    "Rec.model_path": paths["rec"],
                }
            )
            # Load both models now, so a broken install fails here, once.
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
        image = Image.open(io.BytesIO(data))
        width, height = image.size
        if width * height > MAX_PIXELS or min(width, height) < 16:
            raise ValueError
        image.load()
        image = ImageOps.exif_transpose(image)
        return [image.convert("RGB")]
    except Exception:  # noqa: BLE001 - Pillow raises many types; fixed message
        raise OcrUnsupportedError(UNREADABLE) from None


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


def prepare(image):
    """Scale so the long side is between LONG_SIDE_MIN and LONG_SIDE_MAX."""
    from PIL import Image

    long_side = max(image.size)
    if long_side < LONG_SIDE_MIN:
        factor = LONG_SIDE_MIN / long_side
    elif long_side > LONG_SIDE_MAX:
        factor = LONG_SIDE_MAX / long_side
    else:
        return image
    size = (max(1, round(image.width * factor)), max(1, round(image.height * factor)))
    return image.resize(size, Image.Resampling.LANCZOS)


# --- text -----------------------------------------------------------------


def english(text: str) -> str | None:
    """Printable ASCII only; None when the line is mostly another script."""
    kept = "".join(ch for ch in text if 32 <= ord(ch) < 127)
    letters = sum(ch.isalnum() for ch in text)
    kept_letters = sum(ch.isalnum() for ch in kept)
    if not kept.strip() or (letters and kept_letters < letters / 2):
        return None
    return " ".join(kept.split())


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


def read_page(image) -> PageReading:
    import numpy as np

    result = get_engine()(np.ascontiguousarray(np.asarray(image)[:, :, ::-1]))
    lines: list[Line] = []
    vertical = 0
    boxes = result.boxes if result.boxes is not None else []
    for box, text, score in zip(boxes, result.txts or (), result.scores or ()):
        xs = [float(p[0]) for p in box]
        ys = [float(p[1]) for p in box]
        width, height = max(xs) - min(xs), max(ys) - min(ys)
        if height > width * 1.5 and len(text) > 2:
            vertical += 1
            continue
        clean = english(text)
        if clean:
            lines.append(Line(clean, float(score), min(xs), min(ys), max(xs), max(ys)))
    return PageReading(reading_order(lines), vertical)


def read_oriented(image, deadline: float) -> PageReading:
    """Read upright first; try the other three turns only when that reads
    poorly or the text runs vertically. Deterministic: ties keep the
    earlier angle."""
    best = read_page(image)
    if (
        best.lines
        and best.confidence >= GOOD_CONFIDENCE
        and best.vertical <= len(best.lines)
    ):
        return best
    for angle in (90, 180, 270):
        _check(deadline)
        reading = read_page(image.rotate(angle, expand=True))
        if reading.score > best.score:
            best = reading
    return best


def find_secure_qr(images, deadline: float):
    """The first Aadhaar Secure QR found on the pages, decoded, or None."""
    import zxingcpp

    for image in images:
        _check(deadline)
        try:
            codes = zxingcpp.read_barcodes(image, formats=zxingcpp.BarcodeFormat.QRCode)
        except Exception:  # noqa: BLE001, S112 - no QR found: use the text
            continue
        for code in codes:
            text = code.text or ""
            if not text.isdigit():
                continue
            try:
                return aadhaar_qr.decode(text)
            except aadhaar_qr.NotSecureQr:
                continue
    return None


class LocalOcrProvider:
    name = "local"
    version = "rapidocr-3.10/pp-ocrv6-small/1"

    def extract(
        self,
        data: bytes,
        content_type: str,
        fields: list[FieldSpec],
        timeout_seconds: float = 60,
        document_type_code: str | None = None,
    ) -> OcrOutput:
        deadline = time.monotonic() + max(1.0, float(timeout_seconds))
        pages = load_pages(data, content_type)
        get_engine()
        _check(deadline)

        code = (document_type_code or "").upper()
        qr = find_secure_qr(pages, deadline) if code == "AADHAAR" else None

        lines: list[Line] = []
        texts: list[str] = []
        for page in pages:
            _check(deadline)
            reading = read_oriented(prepare(page), deadline)
            lines.extend(reading.lines)
            texts.append("\n".join(ln.text for ln in reading.lines))
        del pages

        found = read_fields(code, lines, [(f.key, f.label) for f in fields], qr)
        return OcrOutput(
            provider=self.name,
            provider_version=self.version,
            raw_text="\n\n".join(t for t in texts if t),
            fields={
                key: ExtractedField(value=value, confidence=confidence)
                for key, (value, confidence) in found.items()
            },
        )
