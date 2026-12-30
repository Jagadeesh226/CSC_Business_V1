"""A PDF is shown as a light picture of its pages; the download stays the
original (30 Dec 2026: previews of scanned PDFs got stuck on a weak line)."""

import io
import subprocess
from concurrent.futures import ThreadPoolExecutor

import pytest
from fpdf import FPDF
from PIL import Image
from pypdf import PdfReader, PdfWriter

from app.services import pdf_picture as service
from app.services.pdf_picture import GAP, MAX_PAGES, WIDE, WIDTH, pdf_picture
from app.services.screen_copy import SMALL_ENOUGH, screen_copy
from tests.test_documents import (
    API,
    catalogue,  # noqa: F401
    customer,  # noqa: F401
    job,  # noqa: F401
    upload_for,
)
from tests.test_lighter_documents import photo

PDF = "application/pdf"


def scan(*colours, width=1500, height=2100, orientation="P") -> bytes:
    """A made-up scanned paper: one photo on each page, each with a coloured
    band at its top to tell the pages apart."""
    pdf = FPDF(orientation=orientation, unit="pt", format=(500, 700))
    for colour in colours:
        page = Image.open(io.BytesIO(photo(width, height, quality=92)))
        page.paste(colour, (0, 0, width, height // 5))
        pdf.add_page()
        pdf.image(page, x=0, y=0, w=pdf.w, h=pdf.h)
    return bytes(pdf.output())


def shown(data: bytes) -> Image.Image:
    return Image.open(io.BytesIO(data)).convert("RGB")


def near(pixel, colour, slack=40) -> bool:
    return all(abs(a - b) <= slack for a, b in zip(pixel, colour, strict=True))


RED, BLUE = (200, 30, 30), (30, 30, 200)


def test_a_scan_of_two_pages_becomes_one_light_picture():
    original = scan(RED, BLUE)
    data, content_type = screen_copy(original, PDF)

    assert content_type == "image/webp"
    assert len(data) < len(original) / 3
    picture = shown(data)
    page = WIDTH * 700 // 500
    assert picture.size == (WIDTH, 2 * page + GAP)
    assert near(picture.getpixel((WIDTH // 2, 100)), RED)
    assert near(picture.getpixel((WIDTH // 2, page + GAP + 100)), BLUE)


def test_a_page_on_its_side_is_drawn_wider():
    picture = shown(pdf_picture(scan(RED, width=2100, height=1500, orientation="L")))
    assert picture.width == WIDE
    assert picture.height == pytest.approx(WIDE * 500 / 700, abs=1)


def test_a_small_photo_is_not_enlarged():
    picture = shown(pdf_picture(scan(RED, width=750, height=1050)))
    assert picture.size == (750, 1050)


def test_answers_typed_into_a_form_are_shown():
    """A form filled in by a program often holds only the answer, not a drawing
    of it."""
    objects = [
        (
            b"<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] "
            b"/NeedAppearances true /DA (/Helv 60 Tf 0 g) "
            b"/DR << /Font << /Helv 5 0 R >> >> >> >>"
        ),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 700] /Annots [4 0 R] >>",
        (
            b"<< /Type /Annot /Subtype /Widget /FT /Tx /T (no) /V (0000) /F 4 "
            b"/Rect [100 300 400 400] /DA (/Helv 60 Tf 0 g) /P 3 0 R >>"
        ),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    data, offsets = b"%PDF-1.7\n", []
    for number, body in enumerate(objects, 1):
        offsets.append(len(data))
        data += b"%d 0 obj\n%s\nendobj\n" % (number, body)
    start = len(data)
    data += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    data += b"".join(b"%010d 00000 n \n" % offset for offset in offsets)
    data += b"trailer << /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF" % (
        len(objects) + 1,
        start,
    )
    picture = shown(pdf_picture(data)).convert("L")
    field = picture.crop((240, 720, 960, 960))
    assert field.getextrema()[0] < 90  # the black digits


def locked() -> bytes:
    writer = PdfWriter(clone_from=io.BytesIO(scan(RED)))
    writer.encrypt("made-up")
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


@pytest.mark.parametrize(
    "make",
    [
        locked,
        lambda: b"%PDF-1.4\n" + b"broken" * 20_000,
        lambda: scan(*[RED] * (MAX_PAGES + 1), width=600, height=840),
    ],
    ids=["password", "broken", "many pages"],
)
def test_a_pdf_that_cannot_be_drawn_is_shown_as_it_is(make):
    data = make()
    assert len(data) > SMALL_ENOUGH
    assert screen_copy(data, PDF) == (data, PDF)


def test_a_very_tall_pdf_is_shown_as_it_is():
    pdf = FPDF(unit="pt", format=(100, 1400))
    pdf.add_page()
    pdf.rect(10, 10, 50, 1300, style="F")
    assert pdf_picture(bytes(pdf.output())) is None


def test_the_pdf_is_opened_without_settings_and_with_a_time_limit(monkeypatch):
    asked = {}

    def run(command, **how):
        asked.update(how, command=command)
        raise subprocess.TimeoutExpired(command, how["timeout"])

    monkeypatch.setattr(service.subprocess, "run", run)
    data = scan(RED)

    assert screen_copy(data, PDF) == (data, PDF)
    assert asked["env"] == {}
    assert asked["timeout"] == service.SECONDS
    assert "-I" in asked["command"]


def test_several_people_can_look_at_once():
    data = scan(RED, BLUE)
    with ThreadPoolExecutor(6) as people:
        pictures = list(people.map(pdf_picture, [data] * 6))
    assert all(pictures)
    assert len(set(pictures)) == 1


def test_nobody_waits_for_ever_for_a_turn(monkeypatch):
    monkeypatch.setattr(service, "SECONDS", 0.05)
    assert service._turn.acquire()
    assert service._turn.acquire()
    try:
        assert pdf_picture(scan(RED)) is None
    finally:
        service._turn.release()
        service._turn.release()


def test_the_download_of_a_pdf_is_the_original(client, job):  # noqa: F811
    original = scan(RED, BLUE)
    doc = upload_for(client, job, "AADHAAR", original, "card.pdf").json()
    url = f"{API}/documents/{doc['id']}"

    preview = client.get(f"{url}/preview")
    download = client.get(f"{url}/download")

    assert preview.headers["content-type"] == "image/webp"
    assert preview.headers["content-disposition"] == 'inline; filename="card.webp"'
    assert preview.headers["cache-control"] == "no-store"
    assert len(preview.content) < len(original) / 3
    assert download.content == original
    assert download.headers["content-type"] == PDF
    assert len(PdfReader(io.BytesIO(download.content)).pages) == 2
