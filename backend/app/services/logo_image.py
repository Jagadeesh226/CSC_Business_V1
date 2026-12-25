"""Logo uploads: check an untrusted image and turn it into a small, clean PNG.

The real format is found from the bytes (never the file name or the
declared type); only PNG, JPEG and WebP are accepted. The image size is
read from the header and checked before any pixels are decoded, so a small
file that claims a huge picture (a decompression bomb) is refused cheaply.
The accepted image is re-encoded as a PNG thumbnail of at most 256 px on
its longer side; re-encoding from bare pixels drops all metadata (EXIF,
GPS, text chunks, ICC profiles, comments).
"""

import hashlib
import io
import threading
from contextlib import contextmanager
from dataclasses import dataclass

from PIL import Image, ImageOps

from app.services.errors import BusinessRuleError
from app.services.file_validation import FileTooLargeError

MAX_LOGO_BYTES = 2 * 1024 * 1024  # 2 MB
MAX_LOGO_SIDE = 10_000  # px, either side
# 16 million pixels (e.g. 4000 x 4000) is far more than a logo needs and
# bounds decode memory (about 64 MB a picture) on a small server.
MAX_LOGO_PIXELS = 16_000_000
LOGO_SIZE = 256  # px, longer side of the stored thumbnail
LOGO_CONTENT_TYPE = "image/png"
TOO_LARGE = "Logos can be at most 2 MB."
TOO_MANY_PIXELS = (
    f"The picture is too large: at most {MAX_LOGO_SIDE} px a side and "
    f"{MAX_LOGO_PIXELS // 1_000_000} million pixels."
)
# Decoding a large picture takes memory; decode a few at a time.
_DECODE_SLOTS = threading.BoundedSemaphore(2)


@dataclass(frozen=True)
class Logo:
    data: bytes
    content_type: str
    sha256: str
    width: int
    height: int


def _sniff(data: bytes) -> str | None:
    """Pillow format name from the file's signature, or None."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "PNG"
    if data.startswith(b"\xff\xd8\xff"):
        return "JPEG"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "WEBP"
    return None


def _has_alpha(image: Image.Image) -> bool:
    return image.mode in ("RGBA", "LA", "PA") or (
        image.mode == "P" and "transparency" in image.info
    )


def _to_8_bit(image: Image.Image) -> Image.Image:
    """16-bit greyscale (PNG) to 8-bit, scaling instead of clipping:
    convert("RGB") would turn every value above 255 white (review N-1)."""
    if image.mode.startswith("I;16") or image.mode == "I":
        return image.convert("I").point(lambda v: v * (1 / 256)).convert("L")
    return image


@contextmanager
def decoded(data: bytes, *, max_pixels: int, draft_side: int, too_many: str):
    """An untrusted picture, checked, decoded and upright (RGB or RGBA).
    Any failure inside the block becomes a 422 with a fixed message. Shared
    by logos and customers' profile pictures."""
    if not data:
        raise BusinessRuleError("The file is empty.")
    image_format = _sniff(data)
    if image_format is None:
        raise BusinessRuleError("Only PNG, JPEG and WebP images are accepted.")
    try:
        # No warnings filter here: warnings.catch_warnings is not thread-safe
        # (review S-1). Pillow raises DecompressionBombError for headers far
        # beyond its limit; anything smaller is refused by our own, lower
        # pixel limit below before any pixels are decoded.
        with _DECODE_SLOTS:
            image = Image.open(io.BytesIO(data), formats=[image_format])
            width, height = image.size
            if (
                width < 1
                or height < 1
                or width > MAX_LOGO_SIDE
                or height > MAX_LOGO_SIDE
                or width * height > max_pixels
            ):
                raise BusinessRuleError(too_many)
            if image_format == "JPEG":
                # Let the JPEG decoder scale down while decoding (less memory).
                image.draft("RGB", (draft_side, draft_side))
            image.load()
            # Turn the picture upright as the camera recorded, before the
            # EXIF that says so is dropped.
            image = ImageOps.exif_transpose(image)
            image = _to_8_bit(image)
            yield image.convert("RGBA" if _has_alpha(image) else "RGB")
    except BusinessRuleError:
        raise
    except Image.DecompressionBombError:
        raise BusinessRuleError(too_many) from None
    except Exception as exc:  # any decode failure of an untrusted file
        raise BusinessRuleError("The image could not be read.") from exc


def normalise_logo(data: bytes) -> Logo:
    if len(data) > MAX_LOGO_BYTES:
        raise FileTooLargeError(TOO_LARGE)
    with decoded(
        data,
        max_pixels=MAX_LOGO_PIXELS,
        draft_side=LOGO_SIZE * 2,
        too_many=TOO_MANY_PIXELS,
    ) as image:
        image.thumbnail((LOGO_SIZE, LOGO_SIZE), Image.Resampling.LANCZOS)
        # A new image from bare pixels: no info, EXIF, ICC or text.
        clean = Image.frombytes(image.mode, image.size, image.tobytes())
        out = io.BytesIO()
        clean.save(out, format="PNG", optimize=True)
    encoded = out.getvalue()
    return Logo(
        data=encoded,
        content_type=LOGO_CONTENT_TYPE,
        sha256=hashlib.sha256(encoded).hexdigest(),
        width=clean.width,
        height=clean.height,
    )
