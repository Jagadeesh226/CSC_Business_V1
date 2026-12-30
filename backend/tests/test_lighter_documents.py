"""Documents take less room on the server and open quickly on screen, and the
download is always the original file, byte for byte (28 Dec 2026)."""

import hashlib
import io
import os
import random

import pytest
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from PIL import Image, ImageDraw
from sqlalchemy import select

from app.core.storage import (
    FORMAT_PREFIX,
    PACKED_PREFIX,
    LocalEncryptedStorage,
    get_storage,
)
from app.models import DocumentVersion
from app.services.screen_copy import SIDE, SMALL_ENOUGH, screen_copy
from tests.test_documents import (
    API,
    audit_actions,
    catalogue,  # noqa: F401
    customer,  # noqa: F401
    job,  # noqa: F401
    upload_for,
)

KEY = bytes(range(32))


@pytest.fixture
def storage(tmp_path):
    return LocalEncryptedStorage(tmp_path, KEY)


def photo(width=3000, height=2250, fmt="JPEG", mode="RGB", **save) -> bytes:
    """A made-up card on a table, with the grain a phone camera adds."""
    grain = Image.effect_noise((width, height), 28).convert(mode)
    picture = Image.blend(grain, Image.new(mode, grain.size, "white"), 0.55)
    draw = ImageDraw.Draw(picture)
    draw.rectangle((9, 9, width - 9, height - 9), outline="black", width=5)
    draw.text((20, 20), "MADE UP CARD 0000", fill="black", font_size=width // 30)
    out = io.BytesIO()
    picture.save(out, fmt, **save)
    return out.getvalue()


def loose_pdf(lines=6000) -> bytes:
    """A PDF written without compression, as some portals make them."""
    text = "".join(
        f"BT /F1 9 Tf 40 {n % 800} Td (Row {n}) Tj ET\n" for n in range(lines)
    )
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >>",
        b"<< /Length %d >>\nstream\n%s\nendstream" % (len(text), text.encode()),
    ]
    out, places = bytearray(b"%PDF-1.4\n"), []
    for number, body in enumerate(objects, 1):
        places.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (number, body)
    start = len(out)
    out += b"xref\n0 5\n0000000000 65535 f \n"
    out += b"".join(b"%010d 00000 n \n" % place for place in places)
    out += b"trailer << /Size 5 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF" % start
    return bytes(out)


# ---------- storage ----------


@pytest.mark.parametrize(
    "data",
    [
        b"",
        b"x",
        b"the same words again and again " * 4000,
        random.Random(1).randbytes(50_000),
        PACKED_PREFIX + b"a file that starts like our own format" * 50,
    ],
    ids=["empty", "one byte", "text", "noise", "looks like ours"],
)
def test_what_was_saved_comes_back_exactly(storage, data):
    assert storage.load(storage.save(data)) == data


def test_a_file_that_can_shrink_takes_less_room(storage, tmp_path):
    data = loose_pdf()
    key = storage.save(data)

    on_disk = (tmp_path / key).read_bytes()
    assert on_disk.startswith(PACKED_PREFIX)
    assert len(on_disk) < len(data) / 4
    assert storage.load(key) == data


def test_a_file_that_cannot_shrink_is_kept_as_it_is(storage, tmp_path):
    data = random.Random(2).randbytes(80_000)
    on_disk = (tmp_path / storage.save(data)).read_bytes()
    assert on_disk.startswith(FORMAT_PREFIX)
    assert len(on_disk) < len(data) + 64


def test_files_saved_before_this_still_open(storage, tmp_path):
    key, nonce = "ab/ab" + "0" * 30, os.urandom(12)
    (tmp_path / "ab").mkdir()
    (tmp_path / key).write_bytes(
        FORMAT_PREFIX
        + nonce
        + AESGCM(KEY).encrypt(nonce, b"an older file", key.encode())
    )
    assert storage.load(key) == b"an older file"


@pytest.mark.parametrize("data", [b"words " * 900, random.Random(3).randbytes(900)])
def test_a_changed_format_mark_is_noticed(storage, tmp_path, data):
    path = tmp_path / storage.save(data)
    sealed = path.read_bytes()
    other = {FORMAT_PREFIX: PACKED_PREFIX, PACKED_PREFIX: FORMAT_PREFIX}[sealed[:4]]
    path.write_bytes(other + sealed[4:])
    with pytest.raises(InvalidTag):
        storage.load(f"{path.parent.name}/{path.name}")
    path.write_bytes(b"CSC9" + sealed[4:])
    with pytest.raises(ValueError, match="Unknown stored file format"):
        storage.load(f"{path.parent.name}/{path.name}")


# ---------- the light copy ----------


def test_a_phone_photo_gets_a_light_copy():
    original = photo(quality=92)
    data, content_type = screen_copy(original, "image/jpeg")

    assert content_type == "image/webp"
    assert len(data) < len(original) / 3
    with Image.open(io.BytesIO(data)) as shown:
        assert shown.size == (SIDE, SIDE * 3 // 4)


def test_a_photo_taken_sideways_is_shown_upright():
    exif = Image.Exif()
    exif[0x0112] = 6  # turned by the camera
    data, _ = screen_copy(photo(quality=92, exif=exif), "image/jpeg")
    with Image.open(io.BytesIO(data)) as shown:
        assert shown.width < shown.height


def test_a_see_through_picture_stays_see_through():
    out = io.BytesIO()
    picture = Image.effect_noise((900, 900), 60).convert("RGBA")
    picture.putalpha(Image.linear_gradient("L").resize((900, 900)))
    picture.save(out, "PNG")
    data, content_type = screen_copy(out.getvalue(), "image/png")
    assert content_type == "image/webp"
    with Image.open(io.BytesIO(data)) as shown:
        assert shown.mode == "RGBA"


@pytest.mark.parametrize(
    ("data", "content_type"),
    [
        (photo(300, 260, quality=60), "image/jpeg"),  # small already
        (loose_pdf(lines=20), "application/pdf"),  # small already
        (b"\xff\xd8\xff" + b"broken" * 20_000, "image/jpeg"),
        (photo(5200, 5000, quality=20), "image/jpeg"),  # more pixels than we open
        (loose_pdf(), "text/plain"),  # a kind we do not know
    ],
    ids=["small", "small pdf", "broken", "huge", "another kind"],
)
def test_anything_else_is_shown_as_it_is(data, content_type):
    assert screen_copy(data, content_type) == (data, content_type)


# ---------- through the API ----------


def test_the_preview_is_light_and_the_download_is_the_original(client, job, db_session):  # noqa: F811
    original = photo(quality=92)
    assert len(original) > SMALL_ENOUGH
    doc = upload_for(client, job, "AADHAAR", original, "card front.jpg").json()
    url = f"{API}/documents/{doc['id']}"

    preview = client.get(f"{url}/preview")
    download = client.get(f"{url}/download")

    assert preview.headers["content-type"] == "image/webp"
    assert (
        preview.headers["content-disposition"] == 'inline; filename="card front.webp"'
    )
    assert len(preview.content) < len(original) / 3
    assert download.content == original
    assert download.headers["content-type"] == "image/jpeg"
    assert download.headers["content-disposition"] == (
        'attachment; filename="card front.jpg"'
    )
    for answer in (preview, download):
        assert answer.headers["x-content-type-options"] == "nosniff"
        assert answer.headers["cache-control"] == "no-store"
    assert audit_actions(db_session, doc["id"])[-2:] == [
        "document_previewed",
        "document_downloaded",
    ]


def test_a_compressed_document_keeps_its_size_and_fingerprint(
    client,
    job,  # noqa: F811
    db_session,
    document_storage,
):
    original = loose_pdf()
    doc = upload_for(client, job, "AADHAAR", original, "statement.pdf").json()
    row = db_session.scalar(
        select(DocumentVersion).where(DocumentVersion.document_id == doc["id"])
    )

    assert row.size_bytes == len(original)
    assert row.sha256 == hashlib.sha256(original).hexdigest()
    assert (document_storage / row.storage_key).stat().st_size < len(original) / 4
    assert get_storage().load(row.storage_key) == original
    assert client.get(f"{API}/documents/{doc['id']}/download").content == original
