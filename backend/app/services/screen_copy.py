"""A light copy of a document, for looking at it on screen.

A phone photo is several megabytes and takes long to open on a slow
internet line. The preview sends a smaller WebP of it, or of the pages of a
PDF, made on the spot and never stored; the download is always the original
file, byte for byte.
"""

import io

from PIL import Image

from app.services.errors import BusinessRuleError
from app.services.logo_image import decoded
from app.services.pdf_picture import pdf_picture

PICTURES = {"image/jpeg", "image/png"}
PDF = "application/pdf"
CONTENT_TYPE = "image/webp"
SIDE = 2000  # px, longer side: the small print of a card stays readable
QUALITY = 80
SMALL_ENOUGH = 60 * 1024  # opens at once as it is
WORTH_IT = 0.8  # of the original size, or the original is shown
MAX_PIXELS = 25_000_000  # as the OCR takes


def screen_copy(data: bytes, content_type: str) -> tuple[bytes, str]:
    """The bytes to show and their type: the light copy, or the original when
    it is small already, of another kind, or cannot be made smaller."""
    if len(data) <= SMALL_ENOUGH:
        return data, content_type
    if content_type in PICTURES:
        light = _light_picture(data)
    elif content_type == PDF:
        light = pdf_picture(data)
    else:
        light = None
    if light is None or len(light) > len(data) * WORTH_IT:
        return data, content_type
    return light, CONTENT_TYPE


def _light_picture(data: bytes) -> bytes | None:
    out = io.BytesIO()
    try:
        with decoded(
            data, max_pixels=MAX_PIXELS, draft_side=SIDE, too_many="Too large."
        ) as image:
            image.thumbnail((SIDE, SIDE), Image.Resampling.LANCZOS)
            image.save(out, format="WEBP", quality=QUALITY)
    except BusinessRuleError:
        return None
    return out.getvalue()
