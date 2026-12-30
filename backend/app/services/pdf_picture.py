"""The pages of a PDF as one light picture, for looking at it on screen.

A scanned PDF is several hundred kilobytes and got stuck on a weak internet
line (30 Dec 2026); its pages as a picture are a fraction of that, and phones
that cannot show a PDF inside a page can show it too. The download is always
the original file.

The PDF is opened in a process of its own, with no settings or secrets, little
memory and little time: PDFs come from outside, pdfium is not made for several
threads at once, and a file that breaks it must not take the site down.
"""

import io
import subprocess
import sys
import threading

WIDTH = 1200  # px of an upright page: the small print of an A4 page is readable
WIDE = 1700  # px of a page lying on its side
GAP = 16  # px between two pages
MAX_HEIGHT = 16_000  # px, all pages together (WebP ends at 16,383)
MAX_PAGES = 8
QUALITY = 70
SECONDS = 10
MEMORY = 1_500 * 1024 * 1024

# Two at a time leave the server free for everything else.
_turn = threading.BoundedSemaphore(2)


def pdf_picture(data: bytes) -> bytes | None:
    """The WebP, or None when the PDF has to be shown as it is: too many
    pages, protected with a password, broken, or too heavy to draw."""
    if not _turn.acquire(timeout=SECONDS):
        return None
    try:
        # -I: nothing from the environment or the current folder is loaded.
        done = subprocess.run(
            [sys.executable, "-I", __file__],
            input=data,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=SECONDS,
            env={},
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    finally:
        _turn.release()
    ok = done.returncode == 0 and done.stdout[:4] == b"RIFF"
    return done.stdout if ok else None


def draw(data: bytes) -> bytes | None:
    """Runs in the process of its own."""
    import pypdfium2
    from PIL import Image

    pdf = pypdfium2.PdfDocument(data)
    if not 0 < len(pdf) <= MAX_PAGES:
        return None
    pdf.init_forms()  # or the answers typed into a form stay invisible
    scales, height = [], -GAP
    for index in range(len(pdf)):
        wide, high = pdf.get_page_size(index)
        scale = (WIDTH if high >= wide else WIDE) / max(wide, 1)
        scales.append(min(scale, _photo_scale(pdf[index], max(wide, high, 1))))
        height += round(high * scales[-1]) + GAP
    if height > MAX_HEIGHT:
        return None
    pages = [
        pdf[index].render(scale=scale).to_pil().convert("RGB")
        for index, scale in enumerate(scales)
    ]
    sheet = Image.new(
        "RGB",
        (
            max(page.width for page in pages),
            sum(page.height for page in pages) + GAP * (len(pages) - 1),
        ),
        (226, 232, 229),
    )
    top = 0
    for page in pages:
        sheet.paste(page, ((sheet.width - page.width) // 2, top))
        top += page.height + GAP
    out = io.BytesIO()
    sheet.save(out, "WEBP", quality=QUALITY, method=3)
    return out.getvalue()


def _photo_scale(page, side: float) -> float:
    """A page that is only a photo is not drawn larger than the photo is."""
    from pypdfium2.raw import FPDF_PAGEOBJ_IMAGE

    things = list(page.get_objects(max_depth=3))
    photos = [thing for thing in things if thing.type == FPDF_PAGEOBJ_IMAGE]
    if len(photos) != 1 or len(things) != 1:
        return float("inf")
    return max(photos[0].get_px_size()) / side


def _limit() -> None:
    import contextlib
    import resource

    # macOS (a developer's computer) does not know the memory limit.
    with contextlib.suppress(ValueError, OSError):
        resource.setrlimit(resource.RLIMIT_AS, (MEMORY, MEMORY))
    resource.setrlimit(resource.RLIMIT_CPU, (SECONDS, SECONDS))


if __name__ == "__main__":
    _limit()
    picture = draw(sys.stdin.buffer.read())
    if picture is None:
        sys.exit(1)
    sys.stdout.buffer.write(picture)
