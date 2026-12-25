"""Customers' profile pictures (client change, 25 Dec 2026): found on the
customer's documents or chosen by staff. Drawn faces and fake data only."""

import io
import json
import os
import subprocess
import sys
from datetime import timedelta

import pytest
from alembic import command
from alembic.config import Config
from face_samples import a4, card, face, png
from flow_helpers import API, ok, run_worker
from ocr_samples import pdf
from PIL import Image
from sqlalchemy import inspect, select, text, update

from app.models import (
    AuditLog,
    BackgroundTask,
    Customer,
    CustomerPhoto,
    Document,
    DocumentType,
)
from app.services import customer_photo_service as photos
from app.services.integration import face_photo, ocr_local
from app.workers import (
    customer_photo_handler,
    document_read_handler,
    ocr_handler,
    registry,
)

CUSTOMERS = f"{API}/customers"
NUMBER = "1234 5678 9012"
NAME = "Asha Testcase"


# ---------- finding the face ----------


@pytest.mark.parametrize(
    "page",
    [
        pytest.param(lambda: face(300), id="photo"),
        pytest.param(lambda: face(1200), id="large-photo"),
        pytest.param(card, id="card"),
        pytest.param(lambda: card().rotate(90, expand=True), id="sideways"),
        pytest.param(lambda: card().rotate(270, expand=True), id="other-side"),
        pytest.param(lambda: card().rotate(180), id="upside-down"),
        pytest.param(lambda: a4(card()), id="page"),
        pytest.param(lambda: a4(card()).rotate(90, expand=True), id="page-sideways"),
    ],
)
def test_the_photo_is_cut_out_upright_and_square(page):
    found = face_photo.from_document([page()])
    assert found is not None and found.width == found.height
    # Upright: hair on top, the shirt below, the face in the middle.
    small = found.resize((60, 60))
    top, middle, bottom = (small.getpixel((30, y)) for y in (8, 27, 58))
    assert sum(top) < 200
    assert middle[0] > 150 and middle[0] > middle[2] + 40
    assert small.getpixel((14, 58))[2] > small.getpixel((14, 58))[0]
    assert bottom != top


def test_a_card_can_repeat_the_photo_small():
    ghost = card()
    ghost.paste(face(110), (1350, 700))
    assert face_photo.from_document([ghost]) is not None


def test_nobody_is_chosen_when_it_is_not_clear_who():
    two = card()
    two.paste(face(290), (1200, 250))
    assert face_photo.from_document([two]) is None
    assert face_photo.from_document([card(photo=False)]) is None
    tiny = Image.new("RGB", (1600, 1000), "white")
    tiny.paste(face(40), (100, 100))
    assert face_photo.from_document([tiny]) is None


def test_the_photo_can_be_on_a_later_page():
    assert face_photo.from_document([card(photo=False), card()]) is not None


def test_a_chosen_picture_without_a_face_is_cut_in_the_middle():
    picture = Image.new("RGB", (400, 200), "white")
    picture.paste((0, 90, 0), (100, 0, 300, 200))
    assert face_photo.from_picture(picture).getcolors() == [(200 * 200, (0, 90, 0))]


def test_a_changed_model_file_is_refused(monkeypatch, tmp_path):
    assert face_photo.verify_model().endswith(".onnx")
    changed = tmp_path / "model.onnx"
    changed.write_bytes(face_photo.MODEL.read_bytes() + b"x")
    monkeypatch.setattr(face_photo, "MODEL", changed)
    with pytest.raises(face_photo.FaceModelError):
        face_photo.verify_model()


@pytest.mark.parametrize(
    "one, other, same",
    [
        ("Asha Testcase", "ASHA TESTCASE", True),
        ("Asha Testcase", "Mrs. Asha R Testcase", True),
        ("Asha Testcase", "Testcase Asha", True),
        ("Asha Testcase", "ASHATESTCASE", True),
        ("Asha Testcase", "Asha", True),
        ("Asha R. Testcase", "Asha Ramesh", True),
        ("Asha Testcase", "Asha Testcose", True),
        ("Ramesh Testcase", "Rajesh Testcase", False),
        ("Asha Testcase", "Asha Otherperson", False),
        ("Asha Testcase", "Mohan Testcase", False),
        ("Asha Mohan Testcase", "Mohan Testcase", False),
        ("Asha Testcase", "", False),
    ],
)
def test_same_name(one, other, same):
    assert photos.same_name(one, other) is same
    assert photos.same_name(other, one) is same


# ---------- helpers ----------


@pytest.fixture(autouse=True)
def worker_tasks():
    """What the production worker registers for these flows, put back after."""
    saved = (dict(registry._REGISTRY), list(registry._MAINTENANCE))
    registry.register(
        photos.TASK_TYPE,
        photos.run_customer_photo,
        on_final_failure=photos.on_failed,
    )
    registry.register(
        ocr_handler.TASK_TYPE,
        ocr_handler.run_document_ocr,
        on_final_failure=ocr_handler.on_ocr_failed,
    )
    registry.register(
        document_read_handler.TASK_TYPE,
        document_read_handler.run_document_read_ocr,
        on_final_failure=document_read_handler.on_read_failed,
    )
    registry._MAINTENANCE[:] = [customer_photo_handler.sweep]
    yield
    registry._REGISTRY.clear()
    registry._REGISTRY.update(saved[0])
    registry._MAINTENANCE[:] = saved[1]


def test_the_worker_registers_the_task_and_the_sweep():
    """In a process of its own, as the worker starts: importing every handler
    here would change what other tests find registered."""
    code = (
        "from app.workers import handlers, registry\n"
        "assert registry.get_spec('customer_photo').on_final_failure\n"
        "assert 'sweep' in [j.__name__ for j in registry.maintenance_jobs()]\n"
    )
    backend = os.path.join(os.path.dirname(__file__), "..")
    subprocess.run([sys.executable, "-c", code], cwd=backend, check=True)
    assert registry.limits_for("customer_photo") == (120, 3)


def work(db_session, photos=0, reading=0):
    """One worker tick: exactly so many documents looked at for a picture,
    and so many read by OCR."""
    run_worker(db_session, reading, photos=photos)


@pytest.fixture
def types(db_session):
    def make(code, role=None, fields=()):
        doc_type = DocumentType(
            code=code,
            name=code.title(),
            vehicle_role=role,
            ocr_fields=[{"key": k, "label": k, "sensitive": False} for k in fields],
        )
        db_session.add(doc_type)
        return doc_type

    made = {
        "AADHAAR": make("AADHAAR", fields=("name", "aadhaar_number")),
        "PHOTO": make("PHOTO"),
        "RC": make("RC", role="registration_certificate"),
        "BILL": make("BILL"),
    }
    db_session.commit()
    return made


def aadhaar(name=NAME, picture=None) -> bytes:
    return png(picture or card(), name=name, aadhaar_number=NUMBER)


def add_document(c, customer_id, doc_type, data, filename="scan.png"):
    return ok(
        c.post(
            f"{CUSTOMERS}/{customer_id}/documents",
            files={"file": (filename, data)},
            data={"document_type_id": str(doc_type.id)},
        ),
        201,
    )["id"]


def later(db_session, *document_ids):
    """Everything in one test has the same now(): make these documents newer
    than the customer, as they are in real life."""
    db_session.execute(
        update(Document)
        .where(Document.id.in_(document_ids))
        .values(created_at=Document.created_at + timedelta(hours=1))
    )
    db_session.commit()


def created_from_document(c, db_session, data, *, read=True, **customer) -> dict:
    document_read = ok(
        c.post(
            f"{API}/document-reads",
            files={"file": ("card.png", data, "image/png")},
            data={"document_type": "aadhaar"},
        ),
        202,
    )
    if read:
        work(db_session, reading=1)
    body = {"name": NAME, "document_read_id": document_read["id"], **customer}
    return ok(c.post(CUSTOMERS, json=body), 201)["customer"]


def detail(c, customer_id) -> dict:
    return ok(c.get(f"{CUSTOMERS}/{customer_id}"))


def picture(c, customer_id) -> Image.Image:
    response = c.get(f"{CUSTOMERS}/{customer_id}/photo")
    assert response.status_code == 200, response.text
    return Image.open(io.BytesIO(response.content))


def put(c, customer_id, data, filename="me.png"):
    return c.put(f"{CUSTOMERS}/{customer_id}/photo", files={"file": (filename, data)})


def photo_tasks(db_session) -> int:
    return len(
        db_session.scalars(
            select(BackgroundTask.id).where(
                BackgroundTask.task_type == "customer_photo"
            )
        ).all()
    )


def actions(db_session, prefix="customer_photo"):
    return [
        (row.action, json.loads(row.details or "{}"), row.user_id)
        for row in db_session.scalars(
            select(AuditLog)
            .where(AuditLog.action.startswith(prefix))
            .order_by(AuditLog.id)
        )
    ]


# ---------- from the customer's document ----------


def test_a_customer_created_from_a_document_gets_its_photo(
    employee_client, types, db_session
):
    c = employee_client
    created = created_from_document(c, db_session, aadhaar())
    assert (created["photo_version"], created["photo_pending"]) == (None, True)
    assert detail(c, created["id"])["photo_pending"] is True
    assert c.get(f"{CUSTOMERS}/{created['id']}/photo").status_code == 404

    work(db_session, photos=1)
    body = detail(c, created["id"])
    assert body["photo_version"] and body["photo_pending"] is False
    listed = ok(c.get(CUSTOMERS))["items"][0]
    assert listed["photo_version"] == body["photo_version"]

    found = picture(c, created["id"])
    assert found.format == "JPEG" and found.width == found.height <= photos.SIZE
    row = db_session.scalar(select(CustomerPhoto))
    assert row.source == "document" and row.set_by is None
    assert b"JFIF" not in row.image_sealed  # stored encrypted
    [(action, info, user_id)] = actions(db_session)
    assert (action, user_id) == ("customer_photo_set", None)
    assert info == {"source": "document", "document_id": row.document_id}
    # Done once: nothing more to look at.
    work(db_session)
    assert photo_tasks(db_session) == 1


def test_the_photo_does_not_wait_for_the_reading(client, types, db_session):
    created = created_from_document(client, db_session, aadhaar(), read=False)
    assert created["photo_pending"] is True
    # The unused read's task finds nothing to do; the document is read.
    work(db_session, photos=1, reading=2)
    assert detail(client, created["id"])["photo_version"]


def test_a_document_without_a_photo_leaves_the_person_logo(client, types, db_session):
    data = aadhaar(picture=card(photo=False))
    created = created_from_document(client, db_session, data)
    work(db_session, photos=1)
    body = detail(client, created["id"])
    assert (body["photo_version"], body["photo_pending"]) == (None, False)
    work(db_session)


def test_a_customer_typed_in_by_hand_has_none(client):
    created = ok(client.post(CUSTOMERS, json={"name": NAME}), 201)["customer"]
    assert (created["photo_version"], created["photo_pending"]) == (None, False)
    body = detail(client, created["id"])
    assert (body["photo_version"], body["photo_pending"]) == (None, False)
    assert client.get(f"{CUSTOMERS}/{created['id']}/photo").status_code == 404


def test_documents_saved_before_this_existed_are_looked_at(
    client, types, make_customer, db_session
):
    customer = make_customer(NAME)
    scan = pdf([a4(card()).rotate(90, expand=True), Image.new("RGB", (900, 1200))])
    document_id = add_document(client, customer.id, types["PHOTO"], scan, "old.pdf")
    later(db_session, document_id)
    assert detail(client, customer.id)["photo_pending"] is True
    work(db_session, photos=1)
    assert detail(client, customer.id)["photo_version"]


def test_another_persons_card_is_never_used(client, types, make_customer, db_session):
    customer = make_customer(NAME)
    other = add_document(
        client, customer.id, types["AADHAAR"], aadhaar("Mohan Otherperson")
    )
    unread = add_document(client, customer.id, types["AADHAAR"], png(card(), x="y"))
    later(db_session, other, unread)
    work(db_session, reading=2)
    work(db_session, photos=2)
    body = detail(client, customer.id)
    assert (body["photo_version"], body["photo_pending"]) == (None, False)
    work(db_session)


def test_the_name_staff_confirm_counts(client, types, make_customer, db_session):
    customer = make_customer(NAME)
    document_id = add_document(
        client, customer.id, types["AADHAAR"], aadhaar("Osho Tostcoso")
    )
    later(db_session, document_id)
    work(db_session, reading=1)
    work(db_session, photos=1)
    assert detail(client, customer.id)["photo_version"] is None
    ok(
        client.post(
            f"{API}/documents/{document_id}/ocr/review",
            json={
                "fields": {"name": NAME, "aadhaar_number": NUMBER},
                "decision": "verify",
            },
        )
    )
    work(db_session, photos=1)
    assert detail(client, customer.id)["photo_version"]


def test_only_documents_that_show_the_customer_are_used(
    client, types, make_customer, db_session
):
    customer = make_customer(NAME)
    ids = [add_document(client, customer.id, types[t], png(card())) for t in ("BILL",)]
    later(db_session, *ids)
    work(db_session)
    # A vehicle's document is not used even when the customer came with it.
    rc = add_document(client, customer.id, types["RC"], png(card()))
    assert db_session.get(Document, rc).created_at == customer.created_at
    assert photos.queue_waiting(db_session) == 0
    assert detail(client, customer.id)["photo_pending"] is False


def test_a_passport_photo_is_tried_before_a_card(
    client, types, make_customer, db_session
):
    customer = make_customer(NAME)
    first = add_document(client, customer.id, types["AADHAAR"], aadhaar())
    later(db_session, first)
    work(db_session, reading=1)
    best = add_document(client, customer.id, types["PHOTO"], png(face()))
    later(db_session, best)
    work(db_session, photos=2)
    assert db_session.scalar(select(CustomerPhoto)).document_id == best
    # The card was not needed, and is still there if the photo is taken away.
    ok(client.post(f"{API}/documents/{best}/archive", json={"reason": "Wrong one"}))
    assert detail(client, customer.id)["photo_version"] is None
    work(db_session, photos=1)
    assert db_session.scalar(select(CustomerPhoto)).document_id == first


@pytest.mark.parametrize("how", ["reject", "archive", "replace"])
def test_a_wrong_documents_photo_goes_with_it(
    client, types, make_customer, db_session, how
):
    customer = make_customer(NAME)
    document_id = add_document(client, customer.id, types["AADHAAR"], aadhaar())
    later(db_session, document_id)
    work(db_session, reading=1)
    work(db_session, photos=1)
    version = detail(client, customer.id)["photo_version"]
    assert version
    if how == "replace":
        blank = aadhaar(picture=card(photo=False))
        response = client.post(
            f"{API}/documents/{document_id}/versions",
            files={"file": ("new.png", blank)},
            data={"change_reason": "Wrong file"},
        )
        assert response.status_code in (200, 201), response.text
    else:
        ok(
            client.post(
                f"{API}/documents/{document_id}/{how}", json={"reason": "Wrong person"}
            )
        )
    assert detail(client, customer.id)["photo_version"] is None
    assert client.get(f"{CUSTOMERS}/{customer.id}/photo").status_code == 404
    assert actions(db_session)[-1][0] == "customer_photo_removed"


def test_a_broken_model_fails_once_and_for_good(
    client, types, make_customer, db_session, monkeypatch
):
    customer = make_customer(NAME)
    add_document(client, customer.id, types["PHOTO"], png(face()))

    def broken(pages):
        raise face_photo.FaceModelError("The face model could not be loaded.")

    monkeypatch.setattr(face_photo, "from_document", broken)
    work(db_session, photos=1)
    task = db_session.scalar(select(BackgroundTask))
    assert (task.task_type, task.status) == ("customer_photo", "failed")
    assert detail(client, customer.id)["photo_pending"] is False
    work(db_session)


def test_a_busy_reader_means_another_try(
    client, types, make_customer, db_session, monkeypatch
):
    customer = make_customer(NAME)
    add_document(client, customer.id, types["PHOTO"], png(face()))
    real = ocr_local.read_pages

    def busy(*args):
        raise ocr_local.OcrTemporaryError("busy")

    monkeypatch.setattr(ocr_local, "read_pages", busy)
    work(db_session, photos=1)
    assert detail(client, customer.id)["photo_pending"] is True
    monkeypatch.setattr(ocr_local, "read_pages", real)
    work(db_session, photos=1)
    assert detail(client, customer.id)["photo_version"]


# ---------- chosen by staff ----------


def test_staff_can_add_change_and_remove_a_picture(
    employee_client, employee_user, make_customer, db_session
):
    c, customer = employee_client, make_customer(NAME)
    first = ok(put(c, customer.id, png(face(600))))
    assert first["photo_version"] and first["photo_pending"] is False
    second = ok(put(c, customer.id, png(face(500, shirt=(150, 40, 40)))))
    assert second["photo_version"] > first["photo_version"]
    assert picture(c, customer.id).size == (320, 320)

    removed = ok(c.delete(f"{CUSTOMERS}/{customer.id}/photo"))
    assert removed["photo_version"] is None
    assert c.delete(f"{CUSTOMERS}/{customer.id}/photo").status_code == 404
    assert c.get(f"{CUSTOMERS}/{customer.id}/photo").status_code == 404
    assert ok(put(c, customer.id, png(face())))["photo_version"]
    assert [(a, d["source"], u) for a, d, u in actions(db_session)] == [
        ("customer_photo_set", "upload", employee_user.id),
        ("customer_photo_set", "upload", employee_user.id),
        ("customer_photo_removed", "upload", employee_user.id),
        ("customer_photo_set", "upload", employee_user.id),
    ]


def test_a_document_never_changes_what_staff_did(
    client, types, make_customer, db_session
):
    chosen, removed = make_customer("Chosen Testcase"), make_customer("Gone Testcase")
    version = ok(put(client, chosen.id, png(face())))["photo_version"]
    ok(put(client, removed.id, png(face())))
    ok(client.delete(f"{CUSTOMERS}/{removed.id}/photo"))
    for customer in (chosen, removed):
        add_document(client, customer.id, types["PHOTO"], png(face()))
    work(db_session)
    assert detail(client, chosen.id)["photo_version"] == version
    body = detail(client, removed.id)
    assert (body["photo_version"], body["photo_pending"]) == (None, False)


def test_staff_win_over_a_document_being_looked_at(
    client, types, make_customer, db_session, monkeypatch
):
    """The picture is chosen while the worker is searching the document."""
    customer = make_customer(NAME)
    add_document(client, customer.id, types["PHOTO"], png(face()))
    real = photos._lock_document

    def chosen_meanwhile(db, document_id):
        values = {"source": "upload", "image_sealed": b"chosen"}
        db.add(CustomerPhoto(customer_id=customer.id, **values))
        db.flush()
        return real(db, document_id)

    monkeypatch.setattr(photos, "_lock_document", chosen_meanwhile)
    work(db_session, photos=1)
    assert db_session.scalar(select(CustomerPhoto)).source == "upload"


def test_the_photo_files_own_data_is_dropped_and_it_is_turned_upright(
    client, make_customer
):
    customer = make_customer(NAME)
    exif = Image.Exif()
    exif[0x0112] = 6  # the camera was held sideways
    exif[0x010F] = "SecretCamera"
    out = io.BytesIO()
    face(600).rotate(90, expand=True).save(out, format="JPEG", exif=exif)
    ok(put(client, customer.id, out.getvalue(), "phone.jpg"))
    stored = client.get(f"{CUSTOMERS}/{customer.id}/photo").content
    assert b"SecretCamera" not in stored and b"Exif" not in stored
    small = picture(client, customer.id).convert("RGB").resize((60, 60))
    assert sum(small.getpixel((30, 8))) < 200  # hair on top


@pytest.mark.parametrize(
    "data, filename, code",
    [
        (b"", "empty.png", 422),
        (b"%PDF-1.7 not a picture", "card.pdf", 422),
        (b"<svg xmlns='http://www.w3.org/2000/svg'/>", "x.png", 422),
        (b"\x89PNG\r\n\x1a\nbroken", "x.png", 422),
    ],
)
def test_files_that_are_not_pictures_are_refused(
    client, make_customer, data, filename, code
):
    customer = make_customer(NAME)
    assert put(client, customer.id, data, filename).status_code == code
    assert detail(client, customer.id)["photo_version"] is None


def test_a_picture_with_too_many_pixels_is_refused(client, make_customer):
    out = io.BytesIO()
    Image.new("L", (9000, 3000)).save(out, format="PNG")
    response = put(client, make_customer(NAME).id, out.getvalue())
    assert response.status_code == 422
    assert "25 million pixels" in response.json()["detail"]


def test_too_large_a_file_is_refused_before_signing_in(anon_client, client):
    big = b"\x89PNG\r\n\x1a\n" + bytes(11 * 1024 * 1024)
    assert put(anon_client, 1, big).status_code == 413
    assert put(client, 1, big).json()["detail"] == "Pictures can be at most 10 MB."


def test_who_may_see_and_change_it(anon_client, client, make_customer):
    customer = make_customer(NAME)
    ok(put(client, customer.id, png(face())))
    url = f"{CUSTOMERS}/{customer.id}/photo"
    assert anon_client.get(url).status_code == 401
    assert put(anon_client, customer.id, png(face())).status_code == 401
    assert anon_client.delete(url).status_code == 401
    missing = f"{CUSTOMERS}/999999/photo"
    assert client.get(missing).status_code == 404
    assert put(client, 999999, png(face())).status_code == 404
    assert client.delete(missing).status_code == 404


def test_the_browser_asks_every_time_but_loads_once(client, make_customer):
    customer = make_customer(NAME)
    ok(put(client, customer.id, png(face())))
    url = f"{CUSTOMERS}/{customer.id}/photo"
    first = client.get(url)
    assert first.headers["content-type"] == "image/jpeg"
    assert first.headers["cache-control"] == "private, no-cache"
    assert first.headers["x-content-type-options"] == "nosniff"
    again = client.get(url, headers={"If-None-Match": first.headers["etag"]})
    assert (again.status_code, again.content) == (304, b"")
    ok(put(client, customer.id, png(face(400))))
    changed = client.get(url, headers={"If-None-Match": first.headers["etag"]})
    assert changed.status_code == 200


def test_a_picture_belongs_to_its_customer_only(client, make_customer, db_session):
    """A row moved to another customer in the database cannot be opened."""
    from app.core.storage import unseal

    customer = make_customer(NAME)
    ok(put(client, customer.id, png(face())))
    row = db_session.scalar(select(CustomerPhoto))
    assert unseal(row.image_sealed, f"customer_photo:{customer.id}")[:2] == b"\xff\xd8"
    with pytest.raises(Exception):  # noqa: B017 - the library's own type
        unseal(row.image_sealed, f"customer_photo:{customer.id + 1}")


def test_the_duplicate_warning_shows_the_picture_too(client, make_customer):
    customer = make_customer(NAME)
    version = ok(put(client, customer.id, png(face())))["photo_version"]
    refused = client.post(CUSTOMERS, json={"name": NAME})
    assert refused.status_code == 409
    [match] = refused.json()["possible_duplicates"]
    assert match["photo_version"] == version


# ---------- the migration ----------


def test_migration_down_and_up_with_pictures(test_engine):
    config = Config(os.path.join(os.path.dirname(__file__), "..", "alembic.ini"))
    previous = os.environ.get("DATABASE_URL")
    os.environ["DATABASE_URL"] = test_engine.url.render_as_string(hide_password=False)
    mark = "migration-test-photo"
    try:
        with test_engine.begin() as c:
            customer = c.scalar(
                text("INSERT INTO customers (name) VALUES (:n) RETURNING id"),
                {"n": mark},
            )
            c.execute(
                text(
                    "INSERT INTO customer_photos (customer_id, source, image_sealed) "
                    "VALUES (:c, 'upload', 'x')"
                ),
                {"c": customer},
            )
            c.execute(
                text(
                    "INSERT INTO background_tasks (task_type, idempotency_key, payload,"
                    " status, attempts, max_attempts, timeout_seconds) VALUES "
                    "('customer_photo', :k, '{}', 'succeeded', 1, 3, 60)"
                ),
                {"k": mark},
            )
        command.downgrade(config, "a8b9c0d1e2f4")
        assert "customer_photos" not in inspect(test_engine).get_table_names()
        command.upgrade(config, "head")
        with test_engine.begin() as c:
            assert c.scalar(text("SELECT count(*) FROM customer_photos")) == 0
            left = text(
                "SELECT count(*) FROM background_tasks WHERE idempotency_key = :k"
            )
            assert c.scalar(left, {"k": mark}) == 0
    finally:
        command.upgrade(config, "head")
        with test_engine.begin() as c:
            c.execute(
                text(
                    "DELETE FROM customer_photos WHERE customer_id IN "
                    "(SELECT id FROM customers WHERE name = :n)"
                ),
                {"n": mark},
            )
            c.execute(text("DELETE FROM customers WHERE name = :n"), {"n": mark})
            c.execute(
                text("DELETE FROM background_tasks WHERE idempotency_key = :k"),
                {"k": mark},
            )
        if previous is None:
            os.environ.pop("DATABASE_URL", None)
        else:
            os.environ["DATABASE_URL"] = previous


def test_a_customer_has_at_most_one_row(db_session, make_customer):
    customer = make_customer(NAME)
    assert db_session.get(Customer, customer.id)
    db_session.add(CustomerPhoto(customer_id=customer.id, source="removed"))
    db_session.flush()
    db_session.add(CustomerPhoto(customer_id=customer.id, source="removed"))
    with pytest.raises(Exception, match="uq_customer_photos_customer_id"):
        db_session.flush()
