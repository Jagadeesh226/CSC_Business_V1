"""Another page for a document that was already uploaded (owner request,
26 Dec 2026: the back of a card remembered after the front was sent).

The pages it has and the new ones become ONE PDF, saved as the document's
next version; the file as first uploaded stays as the version before it.

Pictures are turned upright and redrawn as JPEG, one per page, sized so the
200 dpi the OCR renders PDFs at gives back the picture's own pixels (as the
app does for several pictures sent together). When the result is over the
upload limit they are redrawn smaller, a few times. PDF pages are taken over
as they are. Untrusted input throughout: pictures are bounded by
``logo_image.decoded``, PDFs were checked on upload and the result is
checked like any other file.
"""

import io
from dataclasses import dataclass
from pathlib import PurePath

from PIL import Image
from pypdf import PdfReader, PdfWriter

from app.services.errors import BusinessRuleError
from app.services.file_validation import (
    MAX_BYTES,
    MAX_PDF_PAGES,
    CheckedFile,
    FileTooLargeError,
    check_upload,
    pdf_slot,
)
from app.services.logo_image import MAX_LOGO_SIDE, decoded

PDF = "application/pdf"
PAGE_DPI = 200  # what ocr_local renders at
MAX_PIXELS = 25_000_000  # as the OCR takes
# (longest side in px, JPEG quality), tried in turn until the PDF fits.
ATTEMPTS = ((2500, 85), (2000, 70), (1600, 60), (1200, 50))
TOO_MANY_PIXELS = (
    f"The picture is too large: at most {MAX_LOGO_SIDE} px a side and "
    f"{MAX_PIXELS // 1_000_000} million pixels."
)
TOO_LARGE = (
    "With this page the document would be larger than 10 MB. Take the "
    "picture at a lower camera resolution, or upload it as its own document."
)
TOO_MANY_PAGES = f"A document can have at most {MAX_PDF_PAGES} pages."
UNREADABLE = "The pages could not be joined. Upload the page as its own document."


@dataclass(frozen=True)
class Part:
    """The document's current file, or the one being added."""

    data: bytes
    content_type: str


def _picture_page(data: bytes, side: int, quality: int) -> bytes:
    """A one-page PDF of the picture."""
    with decoded(
        data, max_pixels=MAX_PIXELS, draft_side=side, too_many=TOO_MANY_PIXELS
    ) as image:
        image.thumbnail((side, side), Image.Resampling.LANCZOS)
        if image.mode == "RGBA":
            white = Image.new("RGBA", image.size, (255, 255, 255, 255))
            image = Image.alpha_composite(white, image).convert("RGB")
        # From bare pixels: no EXIF (a phone's GPS position), no comments.
        clean = Image.frombytes("RGB", image.size, image.tobytes())
        out = io.BytesIO()
        clean.save(out, format="PDF", resolution=PAGE_DPI, quality=quality)
    return out.getvalue()


def _join(parts: list[Part], side: int, quality: int) -> bytes:
    writer = PdfWriter()
    for part in parts:
        data = part.data
        if part.content_type != PDF:
            data = _picture_page(data, side, quality)
        with pdf_slot():
            for page in PdfReader(io.BytesIO(data)).pages:
                if len(writer.pages) >= MAX_PDF_PAGES:
                    raise BusinessRuleError(TOO_MANY_PAGES)
                writer.add_page(page)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def joined(current: Part, added: Part, filename: str) -> CheckedFile:
    """The current file with the added page(s) after it, checked."""
    parts = [current, added]
    pictures = any(p.content_type != PDF for p in parts)
    name = f"{PurePath(filename).stem}.pdf"
    for side, quality in ATTEMPTS:
        try:
            data = _join(parts, side, quality)
        except BusinessRuleError:
            raise
        except Exception as exc:  # any failure on an untrusted file
            raise BusinessRuleError(UNREADABLE) from exc
        if len(data) <= MAX_BYTES:
            return check_upload(data, name)
        if not pictures:
            break  # nothing to make smaller
    raise FileTooLargeError(TOO_LARGE)
