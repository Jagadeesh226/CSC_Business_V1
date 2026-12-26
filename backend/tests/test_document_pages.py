"""Another page for a document already uploaded (owner request, 26 Dec 2026:
the back of the Aadhaar card, forgotten when the front was sent)."""

import io
import json

import pytest
from flow_helpers import API, Counter, ok, run_worker, setup_catalogue
from ocr_samples import FAKE_AADHAAR, aadhaar_back, aadhaar_front, jpeg, png
from PIL import Image, ImageDraw
from pypdf import PdfReader, PdfWriter
from sqlalchemy import select

from app.models import AuditLog, Document
from app.services import document_pages, document_service
from app.services.document_pages import Part, joined
from app.services.file_validation import MAX_BYTES, FileTooLargeError, check_upload
from app.services.integration import ocr_local
from app.services.integration.ocr import FieldSpec
from app.services.integration.ocr_local import LocalOcrProvider

RED, BLUE = (200, 30, 30), (30, 30, 200)


def plain(colour=RED, size=(400, 250)) -> Image.Image:
    return Image.new("RGB", size, colour)


def pdf_of(pages: int) -> bytes:
    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=300, height=200)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def colour_at_centre(image: Image.Image):
    return image.getpixel((image.width // 2, image.height // 2))


def near(colour, wanted) -> bool:
    return all(abs(a - b) < 25 for a, b in zip(colour, wanted))


# ---------- joining ----------


def test_two_pictures_become_two_pages_in_order():
    both = joined(
        Part(jpeg(plain(RED)), "image/jpeg"),
        Part(png(plain(BLUE)), "image/png"),
        "aadhaar front.jpg",
    )
    assert (both.content_type, both.page_count) == ("application/pdf", 2)
    assert both.filename == "aadhaar front.pdf"
    first, second = ocr_local.load_pages(both.data, "application/pdf")
    assert near(colour_at_centre(first), RED)
    assert near(colour_at_centre(second), BLUE)
    # At the OCR's 200 dpi the page is the picture, pixel for pixel.
    assert abs(first.width - 400) <= 2 and abs(first.height - 250) <= 2


def test_a_page_after_a_pdf_and_a_pdf_after_a_picture():
    three = joined(
        Part(pdf_of(2), "application/pdf"), Part(png(plain()), "image/png"), "a.pdf"
    )
    assert three.page_count == 3
    assert near(
        colour_at_centre(ocr_local.load_pages(three.data, "application/pdf")[2]), RED
    )
    also = joined(
        Part(png(plain()), "image/png"), Part(pdf_of(2), "application/pdf"), "a.png"
    )
    assert also.page_count == 3
    assert near(
        colour_at_centre(ocr_local.load_pages(also.data, "application/pdf")[0]), RED
    )


def test_a_picture_taken_sideways_stands_upright_and_loses_its_exif():
    tall = Image.new("RGB", (200, 400), RED)
    ImageDraw.Draw(tall).rectangle((0, 0, 200, 100), fill=BLUE)
    # As a phone saves it: lying down, with a note to turn it.
    lying = tall.rotate(90, expand=True)
    both = joined(
        Part(jpeg(lying, exif_orientation=6), "image/jpeg"),
        Part(jpeg(plain()), "image/jpeg"),
        "x.jpg",
    )
    page = ocr_local.load_pages(both.data, "application/pdf")[0]
    assert page.height > page.width
    assert near(page.getpixel((page.width // 2, 40)), BLUE)
    assert b"Exif" not in both.data


def test_see_through_pictures_get_a_white_page():
    clear = Image.new("RGBA", (300, 200), (0, 0, 0, 0))
    both = joined(
        Part(png(clear), "image/png"), Part(png(plain()), "image/png"), "x.png"
    )
    page = ocr_local.load_pages(both.data, "application/pdf")[0]
    assert near(colour_at_centre(page), (255, 255, 255))


def test_big_pictures_are_made_smaller_until_they_fit(monkeypatch):
    noisy = Image.effect_noise((1800, 1400), 90).convert("RGB")
    parts = Part(jpeg(noisy), "image/jpeg"), Part(jpeg(noisy), "image/jpeg")
    full = joined(*parts, "x.jpg").size_bytes
    monkeypatch.setattr(document_pages, "MAX_BYTES", full // 2)
    small = joined(*parts, "x.jpg")
    assert small.size_bytes <= full // 2
    assert small.page_count == 2
    monkeypatch.setattr(document_pages, "MAX_BYTES", 5_000)
    with pytest.raises(FileTooLargeError, match="larger than 10 MB"):
        joined(*parts, "x.jpg")


def test_too_many_pages_and_unreadable_pictures_are_refused():
    with pytest.raises(Exception, match="at most 20 pages"):
        joined(
            Part(pdf_of(20), "application/pdf"), Part(png(plain()), "image/png"), "a"
        )
    with pytest.raises(Exception, match="could not be read"):
        joined(
            Part(b"\x89PNG\r\n\x1a\nnot really", "image/png"),
            Part(png(plain()), "image/png"),
            "a",
        )


def test_front_and_back_joined_are_read_together():
    """The point of it: name and number from the front, address from the
    back, in one reading by the real engine."""
    both = joined(
        Part(jpeg(aadhaar_front()), "image/jpeg"),
        Part(jpeg(aadhaar_back()), "image/jpeg"),
        "aadhaar.jpg",
    )
    read = LocalOcrProvider().extract(
        both.data,
        both.content_type,
        [
            FieldSpec("name", "Name"),
            FieldSpec("date_of_birth", "Date of birth"),
            FieldSpec("aadhaar_number", "Aadhaar number", True),
            FieldSpec("address", "Address"),
        ],
        document_type_code="AADHAAR",
    )
    values = {k: f.value for k, f in read.fields.items()}
    assert values["name"] == "Asha Verma"
    assert values["date_of_birth"] == "1991-08-14"
    assert values["aadhaar_number"].replace(" ", "") == FAKE_AADHAAR.replace(" ", "")
    assert "MG Layout" in values["address"] and "560001" in values["address"]


# ---------- through the API ----------


@pytest.fixture
def catalogue(client):
    return setup_catalogue(client)


@pytest.fixture
def desk(make_client, make_user, catalogue):
    return Counter(make_client(make_user("employee")), catalogue["service"])


def front(fields=None) -> bytes:
    """A real picture that also carries the fake provider's answer."""
    script = {"fields": fields or {"name": ["Asha Verma", 0.97]}}
    return png(plain()) + b"FAKEOCR:" + json.dumps(script).encode()


def add_page(client, document_id, data=None, name="back.jpg", **form):
    return client.post(
        f"{API}/documents/{document_id}/pages",
        files={"file": (name, data or jpeg(plain(BLUE)), "image/jpeg")},
        data=form,
    )


@pytest.fixture
def job(desk):
    customer = desk.new_customer("Asha Verma", "9876543210")["customer"]
    return desk.open_job(customer["id"])


def test_a_page_is_added_to_the_same_document_and_read_again(desk, job, db_session):
    doc = desk.upload(job, "AADHAAR", front())
    run_worker(db_session, expect=1)
    checked = ok(
        desk.c.post(
            f"{API}/documents/{doc['id']}/ocr/review",
            json={
                "decision": "verify",
                "fields": {"name": "Asha Verma", "aadhaar_number": None}
                | {"address": None},
            },
        )
    )
    assert checked["document"]["status"] == "verified"

    after = ok(add_page(desk.c, doc["id"], document_version=1), 201)

    assert after["id"] == doc["id"]
    assert (after["current_version"], after["page_count"]) == (2, 2)
    assert after["content_type"] == "application/pdf"
    assert after["filename"].endswith(".pdf")
    # To be read and checked again, like any new version.
    assert after["status"] == "processing"
    assert after["verified_at"] is None
    newest = max(after["versions"], key=lambda v: v["version"])
    assert newest["change_reason"] == document_service.PAGE_ADDED
    # The front as it was sent is still version 1.
    old = desk.c.get(f"{API}/documents/{doc['id']}/download", params={"version": 1})
    assert old.headers["content-type"] == "image/png"
    new = desk.c.get(f"{API}/documents/{doc['id']}/download")
    assert len(PdfReader(io.BytesIO(new.content)).pages) == 2
    # Still one document on the job's checklist.
    assert [d["id"] for d in desk.item(job, "AADHAAR")["documents"]] == [doc["id"]]
    run_worker(db_session, expect=1)
    assert ok(desk.c.get(f"{API}/documents/{doc['id']}"))["status"] == "needs_review"
    audit = db_session.scalars(
        select(AuditLog).where(AuditLog.action == "document_version_added")
    ).one()
    assert json.loads(audit.details) == {"version": 2, "page_added": True}


def test_a_third_page_goes_after_the_second(desk, job):
    doc = desk.upload(job, "AADHAAR", front())
    ok(add_page(desk.c, doc["id"]), 201)
    after = ok(add_page(desk.c, doc["id"], document_version=2), 201)
    assert (after["current_version"], after["page_count"]) == (3, 3)


def test_a_rejected_document_can_get_its_missing_side(desk, job, db_session):
    doc = desk.upload(job, "AADHAAR", front())
    run_worker(db_session, expect=1)
    ok(
        desk.c.post(
            f"{API}/documents/{doc['id']}/reject",
            json={"reason": "The back side is missing."},
        )
    )
    after = ok(add_page(desk.c, doc["id"]), 201)
    assert (after["status"], after["rejection_reason"]) == ("processing", None)


def test_the_page_is_not_added_to_a_newer_version(desk, job):
    doc = desk.upload(job, "AADHAAR", front())
    ok(add_page(desk.c, doc["id"]), 201)
    stale = add_page(desk.c, doc["id"], document_version=1)
    assert stale.status_code == 409
    assert ok(desk.c.get(f"{API}/documents/{doc['id']}"))["current_version"] == 2


def test_a_version_arriving_while_the_pages_are_joined_wins(
    desk, job, db_session, monkeypatch
):
    """Joining happens before the lock: someone else's new version must not
    be buried under pages of the old one."""
    doc = desk.upload(job, "AADHAAR", front())
    real = document_pages.joined

    def slow(*args):
        both = real(*args)
        db_session.get(Document, doc["id"]).current_version = 2
        db_session.flush()
        return both

    monkeypatch.setattr(document_pages, "joined", slow)
    response = add_page(desk.c, doc["id"])
    assert response.status_code == 409, response.text


def test_who_may_add_a_page(client, desk, job, make_client, make_user, db_session):
    doc = desk.upload(job, "AADHAAR", front())
    stranger = make_client(make_user("employee"))
    assert add_page(stranger, doc["id"]).status_code == 404
    denied = select(AuditLog).where(AuditLog.action == "document_access_denied")
    assert db_session.scalar(denied) is not None
    # The admin may, and a page never opens an archived document again.
    ok(add_page(client, doc["id"]), 201)
    ok(client.post(f"{API}/documents/{doc['id']}/archive", json={"reason": "Wrong"}))
    refused = add_page(client, doc["id"])
    assert refused.status_code == 422
    assert "archived" in refused.json()["detail"]


def test_a_cancelled_jobs_document_gets_no_page(client, desk, job):
    doc = desk.upload(job, "AADHAAR", front())
    ok(client.post(f"{API}/jobs/{job['id']}/cancel", json={"reason": "test"}))
    assert add_page(desk.c, doc["id"]).status_code == 422
    assert add_page(client, doc["id"]).status_code == 422


def test_a_document_of_two_jobs_only_gets_a_page_from_an_admin(client, desk, job):
    photo = desk.upload(job, "PHOTO", png(plain()))
    second = desk.open_job(job["customer"]["id"])
    linked = {
        d["id"]
        for i in desk.c.get(f"{API}/jobs/{second['id']}/checklist").json()["items"]
        for d in i["documents"]
    }
    if photo["id"] not in linked:
        item = desk.item(second, "PHOTO")
        ok(
            desk.c.post(
                f"{API}/jobs/{second['id']}/checklist/{item['id']}/documents",
                json={"document_id": photo["id"]},
            )
        )
    assert add_page(desk.c, photo["id"]).status_code == 409
    ok(add_page(client, photo["id"]), 201)


@pytest.mark.parametrize(
    "data, name, status",
    [
        (b"GIF89a....", "x.gif", 422),
        (b"\xff\xd8\xff not a picture", "x.jpg", 422),
        (b"\x89PNG\r\n\x1a\n" + b"0" * MAX_BYTES, "x.png", 413),
    ],
)
def test_bad_files_change_nothing(desk, job, data, name, status):
    doc = desk.upload(job, "AADHAAR", front())
    assert add_page(desk.c, doc["id"], data, name).status_code == status
    after = ok(desk.c.get(f"{API}/documents/{doc['id']}"))
    assert (after["current_version"], len(after["versions"])) == (1, 1)


def test_a_vehicle_status_screenshot_stays_one_picture(client, db_session, job, desk):
    from app.models import DocumentType

    shot = db_session.scalar(
        select(DocumentType).where(
            DocumentType.vehicle_role == "vehicle_status_screenshot"
        )
    )
    if shot is None:
        shot = DocumentType(
            code="SHOT", name="Screenshot", vehicle_role="vehicle_status_screenshot"
        )
        db_session.add(shot)
        db_session.flush()
    doc = ok(
        client.post(
            f"{API}/customers/{job['customer']['id']}/documents",
            files={"file": ("s.png", png(plain()), "image/png")},
            data={"document_type_id": str(shot.id)},
        ),
        201,
    )
    refused = add_page(client, doc["id"])
    assert refused.status_code == 422
    assert "PNG or JPEG image" in refused.json()["detail"]


def test_the_customers_picture_from_the_front_stays(client, make_customer, db_session):
    """Replacing a file removes the profile picture taken from it; adding
    the back of the same card must not."""
    from app.models import CustomerPhoto

    customer = make_customer(name="Asha Verma")
    doc = ok(
        client.post(
            f"{API}/customers/{customer.id}/documents",
            files={"file": ("f.png", png(plain()), "image/png")},
        ),
        201,
    )
    db_session.add(
        CustomerPhoto(
            customer_id=customer.id,
            source="document",
            document_id=doc["id"],
            image_sealed=b"x",
        )
    )
    db_session.flush()
    ok(add_page(client, doc["id"]), 201)
    assert db_session.scalar(select(CustomerPhoto)).document_id == doc["id"]


def test_checked_file_is_what_an_upload_would_be():
    both = joined(
        Part(png(plain()), "image/png"), Part(png(plain()), "image/png"), "a.png"
    )
    again = check_upload(both.data, both.filename)
    assert again == both
