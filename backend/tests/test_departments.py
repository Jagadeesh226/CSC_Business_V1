"""Client "Phase 3 — Departments": category tabs, catalogue logos and
"most used first" ordering of categories and services."""

import importlib.util
import io
import struct
import zlib
from datetime import timedelta
from pathlib import Path

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from PIL import Image, PngImagePlugin
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import IntegrityError

from app.models import AuditLog, CatalogueImage, Job, ServiceCategory
from app.services.logo_image import MAX_LOGO_BYTES

API = "/api/v1"
CATEGORIES = f"{API}/service-categories"
SERVICES = f"{API}/services"


def make_category(client, name, code=None, **extra):
    response = client.post(
        CATEGORIES, json={"name": name, "code": code or name[:10], **extra}
    )
    assert response.status_code == 201, response.text
    return response.json()


def make_svc(client, category, name, code=None, **extra):
    response = client.post(
        SERVICES,
        json={
            "category_id": category["id"],
            "name": name,
            "code": code or name[:10].replace(" ", "-"),
            "fee_type": "fixed",
            "default_service_fee": "100",
            **extra,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


@pytest.fixture
def category(client):
    return make_category(client, "Revenue", "REVENUE")


@pytest.fixture
def service(client, category):
    return make_svc(client, category, "Income Certificate", "INCOME")


def image_bytes(fmt="PNG", size=(40, 20), mode="RGB", color=(200, 30, 30), **save):
    out = io.BytesIO()
    Image.new(mode, size, color).save(out, format=fmt, **save)
    return out.getvalue()


def put_logo(c, url, data, filename="logo.png", content_type="image/png"):
    return c.put(url, files={"file": (filename, data, content_type)})


# ---------- category tab ----------


def test_category_tab_defaults_to_departments(client, category, service):
    assert category["tab"] == "departments"
    assert category["logo_version"] is None
    assert category["recent_job_count"] == 0
    assert service["category"]["tab"] == "departments"
    assert service["logo_version"] is None
    assert service["recent_job_count"] == 0


def test_category_tab_create_update_and_validation(client, category):
    vahan = make_category(client, "Vahan Work", "VAHAN", tab="rto_vahan")
    assert vahan["tab"] == "rto_vahan"
    url = f"{CATEGORIES}/{category['id']}"
    moved = client.patch(url, json={"tab": "rto_sarthi"})
    assert moved.status_code == 200, moved.text
    assert moved.json()["tab"] == "rto_sarthi"
    insured = client.patch(url, json={"tab": "vehicle_insurance"})
    assert insured.status_code == 200, insured.text
    assert insured.json()["tab"] == "vehicle_insurance"
    listed = client.get(CATEGORIES, params={"tab": "vehicle_insurance"}).json()
    assert [c["id"] for c in listed] == [category["id"]]
    assert client.patch(url, json={"tab": None}).status_code == 422
    assert client.patch(url, json={"tab": "vehicles"}).status_code == 422
    bad = client.post(CATEGORIES, json={"name": "X", "code": "XX", "tab": "other"})
    assert bad.status_code == 422


def test_tab_change_is_audited(client, category, db_session):
    client.patch(f"{CATEGORIES}/{category['id']}", json={"tab": "rto_vahan"})
    details = db_session.scalars(
        select(AuditLog.details).where(
            AuditLog.action == "service_category_updated",
            AuditLog.entity_id == category["id"],
        )
    ).all()
    assert any('"tab"' in d for d in details)


def test_employees_cannot_change_the_tab(employee_client, category):
    response = employee_client.patch(
        f"{CATEGORIES}/{category['id']}", json={"tab": "rto_vahan"}
    )
    assert response.status_code == 403


def test_lists_filter_by_tab(client, employee_client):
    dept = make_category(client, "Revenue", "REVENUE")
    vahan = make_category(client, "Vahan Work", "VAHAN", tab="rto_vahan")
    sarthi = make_category(client, "Sarthi Work", "SARTHI", tab="rto_sarthi")
    insurance = make_category(
        client, "Motor Insurance", "MOTOR-INS", tab="vehicle_insurance"
    )
    assert insurance["tab"] == "vehicle_insurance"
    income = make_svc(client, dept, "Income Certificate", "INCOME")
    transfer = make_svc(client, vahan, "Ownership Transfer", "TRANSFER")
    licence = make_svc(client, sarthi, "Licence Renewal", "LICENCE")
    policy = make_svc(client, insurance, "Two Wheeler Policy", "TW-POLICY")
    assert policy["category"]["tab"] == "vehicle_insurance"

    def ids(url, **params):
        return [i["id"] for i in employee_client.get(url, params=params).json()]

    assert ids(CATEGORIES, tab="departments") == [dept["id"]]
    assert ids(CATEGORIES, tab="rto_vahan") == [vahan["id"]]
    assert ids(CATEGORIES, tab="vehicle_insurance") == [insurance["id"]]
    assert sorted(ids(CATEGORIES)) == sorted(
        [dept["id"], vahan["id"], sarthi["id"], insurance["id"]]
    )
    assert ids(SERVICES, tab="departments") == [income["id"]]
    assert ids(SERVICES, tab="rto_sarthi") == [licence["id"]]
    assert ids(SERVICES, tab="vehicle_insurance") == [policy["id"]]
    assert ids(SERVICES, category_id=vahan["id"]) == [transfer["id"]]
    assert ids(SERVICES, category_id=vahan["id"], tab="departments") == []
    assert employee_client.get(CATEGORIES, params={"tab": "x"}).status_code == 422
    assert employee_client.get(SERVICES, params={"tab": "x"}).status_code == 422


def test_inactive_rules_are_unchanged(client, category, service):
    other = make_svc(client, category, "Caste Certificate", "CASTE")
    client.patch(f"{SERVICES}/{other['id']}", json={"is_active": False})
    active = client.get(SERVICES, params={"active": True, "tab": "departments"})
    assert [s["id"] for s in active.json()] == [service["id"]]
    every = client.get(SERVICES, params={"tab": "departments"}).json()
    assert {s["id"] for s in every} == {service["id"], other["id"]}


def test_database_keeps_tab_to_known_values(db_session, category):
    with pytest.raises(IntegrityError), db_session.begin_nested():
        db_session.execute(
            update(ServiceCategory)
            .where(ServiceCategory.id == category["id"])
            .values(tab="elsewhere")
        )


MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "migrations"
    / "versions"
    / "d1e2f3a4b5c7_departments_tabs_and_logos.py"
)


def test_migration_puts_existing_categories_on_departments(db_session):
    spec = importlib.util.spec_from_file_location("departments", MIGRATION)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    connection = db_session.connection()
    # Inside this test's transaction (rolled back afterwards).
    with Operations.context(MigrationContext.configure(connection)):
        migration.downgrade()
    connection.execute(
        text(
            "INSERT INTO service_categories (name, code, is_active, sort_order) "
            "VALUES ('Old Category', 'OLD-CAT', true, 0)"
        )
    )
    with Operations.context(MigrationContext.configure(connection)):
        migration.upgrade()
    tab = connection.execute(
        text("SELECT tab FROM service_categories WHERE code = 'OLD-CAT'")
    ).scalar()
    assert tab == "departments"
    assert connection.execute(text("SELECT to_regclass('catalogue_images')")).scalar()


VEHICLE_INSURANCE_MIGRATION = MIGRATION.with_name(
    "d2e3f4a5b6c7_vehicle_insurance_tab.py"
)


def test_vehicle_insurance_migration_down_and_up(db_session, category):
    spec = importlib.util.spec_from_file_location(
        "vehicle_insurance_tab", VEHICLE_INSURANCE_MIGRATION
    )
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    db_session.execute(
        update(ServiceCategory)
        .where(ServiceCategory.id == category["id"])
        .values(tab="vehicle_insurance")
    )
    db_session.flush()
    connection = db_session.connection()

    def set_tab(tab):
        connection.execute(
            text("UPDATE service_categories SET tab = :tab WHERE id = :id"),
            {"tab": tab, "id": category["id"]},
        )

    def tab_now():
        return connection.execute(
            text("SELECT tab FROM service_categories WHERE id = :id"),
            {"id": category["id"]},
        ).scalar()

    # Inside this test's transaction (rolled back afterwards).
    with Operations.context(MigrationContext.configure(connection)):
        migration.downgrade()
    assert tab_now() == "departments"  # moved back, category kept
    with pytest.raises(IntegrityError), connection.begin_nested():
        set_tab("vehicle_insurance")  # the old constraint refuses it
    set_tab("rto_sarthi")  # the old tabs still work

    with Operations.context(MigrationContext.configure(connection)):
        migration.upgrade()
    set_tab("vehicle_insurance")
    assert tab_now() == "vehicle_insurance"
    with pytest.raises(IntegrityError), connection.begin_nested():
        set_tab("elsewhere")


# ---------- logos ----------


def test_category_logo_upload_read_and_delete(client, employee_client, category):
    url = f"{CATEGORIES}/{category['id']}/logo"
    assert employee_client.get(url).status_code == 404  # none yet
    response = put_logo(client, url, image_bytes(size=(600, 300)))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["id"] == category["id"]
    version = body["logo_version"]
    assert isinstance(version, int)

    listed = employee_client.get(CATEGORIES).json()
    assert listed[0]["logo_version"] == version

    got = employee_client.get(url, params={"v": version})
    assert got.status_code == 200
    assert got.headers["content-type"] == "image/png"
    assert got.headers["cache-control"] == "private, max-age=86400"
    assert got.headers["etag"].startswith('"')
    picture = Image.open(io.BytesIO(got.content))
    assert picture.format == "PNG"
    assert picture.size == (256, 128)  # longer side 256, shape kept

    assert client.delete(url).status_code == 204
    assert employee_client.get(url).status_code == 404
    assert employee_client.get(CATEGORIES).json()[0]["logo_version"] is None
    assert client.delete(url).status_code == 204  # nothing left: still fine


def test_service_logo_and_new_version_on_each_upload(client, service, db_session):
    url = f"{SERVICES}/{service['id']}/logo"
    first = put_logo(client, url, image_bytes()).json()["logo_version"]
    second = put_logo(client, url, image_bytes(color=(0, 0, 255))).json()
    assert second["logo_version"] not in (None, first)
    assert (
        client.get(f"{SERVICES}/{service['id']}").json()["logo_version"]
        == (second["logo_version"])
    )
    assert client.get(SERVICES).json()[0]["logo_version"] == second["logo_version"]
    # The old picture is replaced, not kept.
    count = db_session.scalar(
        select(func.count(CatalogueImage.id)).where(
            CatalogueImage.service_id == service["id"]
        )
    )
    assert count == 1
    # Logos of a service do not show on its category, and the other way.
    assert client.get(CATEGORIES).json()[0]["logo_version"] is None


def test_small_logos_are_not_enlarged(client, service):
    url = f"{SERVICES}/{service['id']}/logo"
    put_logo(client, url, image_bytes(size=(32, 48)))
    picture = Image.open(io.BytesIO(client.get(url).content))
    assert picture.size == (32, 48)


@pytest.mark.parametrize(
    ("fmt", "mode", "color", "filename", "declared"),
    [
        ("JPEG", "RGB", (10, 120, 10), "logo.jpg", "image/jpeg"),
        ("WEBP", "RGBA", (10, 120, 10, 128), "logo.webp", "image/webp"),
        # The name and declared type do not matter: the bytes do.
        ("PNG", "RGBA", (0, 0, 0, 0), "logo.jpg", "application/octet-stream"),
    ],
)
def test_accepted_formats(client, service, fmt, mode, color, filename, declared):
    url = f"{SERVICES}/{service['id']}/logo"
    data = image_bytes(fmt, mode=mode, color=color)
    response = put_logo(client, url, data, filename, declared)
    assert response.status_code == 200, response.text
    picture = Image.open(io.BytesIO(client.get(url).content))
    assert picture.format == "PNG"
    assert picture.mode == ("RGBA" if mode == "RGBA" else "RGB")


@pytest.mark.parametrize(
    ("data", "filename", "declared"),
    [
        (image_bytes("GIF", mode="P", color=1), "logo.gif", "image/gif"),
        (image_bytes("BMP"), "logo.png", "image/png"),  # spoofed extension
        (b"%PDF-1.4\n%fake pdf\n", "logo.png", "image/png"),
        (b"<svg xmlns='http://www.w3.org/2000/svg'/>", "logo.svg", "image/svg+xml"),
        (b"\x89PNG\r\n\x1a\n" + b"not really a png", "logo.png", "image/png"),
        (b"", "logo.png", "image/png"),
    ],
    ids=["gif", "bmp-as-png", "pdf-as-png", "svg", "broken-png", "empty"],
)
def test_wrong_or_spoofed_files_are_refused(client, category, data, filename, declared):
    url = f"{CATEGORIES}/{category['id']}/logo"
    response = put_logo(client, url, data, filename, declared)
    assert response.status_code == 422, response.text
    assert client.get(url).status_code == 404


def test_files_over_2_mb_are_refused(client, category):
    url = f"{CATEGORIES}/{category['id']}/logo"
    big = b"\x89PNG\r\n\x1a\n" + b"0" * MAX_LOGO_BYTES
    response = put_logo(client, url, big)
    assert response.status_code == 413
    assert response.json() == {"detail": "Logos can be at most 2 MB."}


def test_oversized_logo_refused_before_sign_in(anon_client, category):
    big = b"0" * (3 * 1024 * 1024)
    response = put_logo(anon_client, f"{CATEGORIES}/{category['id']}/logo", big)
    assert response.status_code == 413


def _png_claiming(width: int, height: int) -> bytes:
    """A tiny PNG whose header claims a huge picture."""

    def chunk(kind: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(kind + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", crc)

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(b"\x00" * 64))
        + chunk(b"IEND", b"")
    )


@pytest.mark.parametrize(
    "data",
    [
        _png_claiming(60_000, 60_000),  # beyond Pillow's own bomb limit
        _png_claiming(20_000, 10),  # one side too long
        _png_claiming(6_000, 6_000),  # 36 million pixels
        _png_claiming(4_001, 4_000),  # just over 16 million pixels
    ],
    ids=["bomb-header", "too-wide", "too-many-pixels", "just-over-16-mp"],
)
def test_huge_dimensions_are_refused(client, category, data):
    response = put_logo(client, f"{CATEGORIES}/{category['id']}/logo", data)
    assert response.status_code == 422, response.text
    assert "too large" in response.json()["detail"]


def test_real_decompression_bomb_is_refused(client, category):
    """A small file (well under 2 MB) that would decode to 100 million pixels."""
    data = image_bytes(size=(10_000, 10_000), mode="1", color=0)
    assert len(data) < MAX_LOGO_BYTES
    response = put_logo(client, f"{CATEGORIES}/{category['id']}/logo", data)
    assert response.status_code == 422
    assert "too large" in response.json()["detail"]


def _stored(client, url):
    return Image.open(io.BytesIO(client.get(url).content))


def _close(pixel, expected, tolerance=12):
    return all(abs(a - b) <= tolerance for a, b in zip(pixel, expected, strict=True))


def test_16_bit_greyscale_is_scaled_not_clipped(client, service):
    """Review N-1: a mid-grey 16-bit PNG stays mid-grey."""
    out = io.BytesIO()
    Image.new("I;16", (64, 64), 30000).save(out, format="PNG")
    url = f"{SERVICES}/{service['id']}/logo"
    assert put_logo(client, url, out.getvalue()).status_code == 200
    assert _close(_stored(client, url).getpixel((10, 10)), (117, 117, 117), 2)


@pytest.mark.parametrize("fmt", ["WEBP", "PNG"], ids=["animated-webp", "apng"])
def test_animated_images_keep_the_first_frame(client, service, fmt):
    frames = [Image.new("RGB", (64, 64), c) for c in ((255, 0, 0), (0, 0, 255))]
    out = io.BytesIO()
    extra = {"lossless": True} if fmt == "WEBP" else {}
    frames[0].save(
        out, format=fmt, save_all=True, append_images=frames[1:], duration=100, **extra
    )
    data = out.getvalue()
    assert getattr(Image.open(io.BytesIO(data)), "n_frames", 1) == 2
    url = f"{SERVICES}/{service['id']}/logo"
    assert put_logo(client, url, data).status_code == 200
    stored = _stored(client, url)
    assert getattr(stored, "n_frames", 1) == 1
    assert _close(stored.convert("RGB").getpixel((10, 10)), (255, 0, 0))


def test_cmyk_jpeg_is_converted(client, service):
    data = image_bytes("JPEG", mode="CMYK", color=(0, 255, 255, 0))  # red
    url = f"{SERVICES}/{service['id']}/logo"
    assert put_logo(client, url, data, "logo.jpg", "image/jpeg").status_code == 200
    stored = _stored(client, url)
    assert stored.mode == "RGB"
    assert _close(stored.getpixel((10, 10)), (255, 0, 0), 30)


def test_palette_png_keeps_transparency(client, service):
    picture = Image.new("P", (64, 64), 0)
    picture.putpalette([0, 0, 0, 255, 0, 0] + [0] * 762)
    for x in range(32, 64):
        for y in range(64):
            picture.putpixel((x, y), 1)
    out = io.BytesIO()
    picture.save(out, format="PNG", transparency=0)
    url = f"{SERVICES}/{service['id']}/logo"
    assert put_logo(client, url, out.getvalue()).status_code == 200
    stored = _stored(client, url)
    assert stored.mode == "RGBA"
    assert stored.getpixel((5, 5))[3] == 0  # transparent half
    assert stored.getpixel((60, 5)) == (255, 0, 0, 255)


@pytest.mark.parametrize(
    ("fmt", "filename"), [("PNG", "logo.png"), ("JPEG", "logo.jpg")]
)
def test_truncated_files_are_refused(client, service, fmt, filename):
    out = io.BytesIO()
    # Noise does not compress, so half the file cuts into the pixel data.
    Image.effect_noise((128, 128), 64).convert("RGB").save(out, format=fmt)
    data = out.getvalue()
    response = put_logo(
        client, f"{SERVICES}/{service['id']}/logo", data[: len(data) // 2]
    )
    assert response.status_code == 422, response.text
    assert response.json()["detail"] == "The image could not be read."


def test_metadata_is_stripped(client, service):
    exif = Image.Exif()
    exif[0x010F] = "SecretCameraMaker"  # Make
    exif[0x0131] = "SecretSoftware"  # Software
    jpeg = image_bytes("JPEG", size=(300, 300), exif=exif.tobytes())
    assert b"SecretCameraMaker" in jpeg
    url = f"{SERVICES}/{service['id']}/logo"
    assert put_logo(client, url, jpeg, "photo.jpg", "image/jpeg").status_code == 200
    stored = client.get(url).content
    assert b"SecretCameraMaker" not in stored
    assert b"Exif" not in stored
    assert Image.open(io.BytesIO(stored)).getexif() == {}

    info = PngImagePlugin.PngInfo()
    info.add_text("Comment", "SecretPngComment")
    png = image_bytes(pnginfo=info)
    assert b"SecretPngComment" in png
    assert put_logo(client, url, png).status_code == 200
    stored = client.get(url).content
    assert b"SecretPngComment" not in stored
    assert Image.open(io.BytesIO(stored)).text == {}


def test_exif_orientation_is_applied_before_stripping(client, service):
    exif = Image.Exif()
    exif[0x0112] = 6  # rotate 90 degrees clockwise to view
    jpeg = image_bytes("JPEG", size=(200, 100), exif=exif.tobytes())
    url = f"{SERVICES}/{service['id']}/logo"
    put_logo(client, url, jpeg, "photo.jpg", "image/jpeg")
    assert Image.open(io.BytesIO(client.get(url).content)).size == (100, 200)


def test_etag_and_if_none_match(client, employee_client, service):
    url = f"{SERVICES}/{service['id']}/logo"
    put_logo(client, url, image_bytes())
    first = employee_client.get(url)
    etag = first.headers["etag"]
    again = employee_client.get(url, headers={"If-None-Match": etag})
    assert again.status_code == 304
    assert again.content == b""
    assert again.headers["etag"] == etag
    assert again.headers["cache-control"] == "private, max-age=86400"
    weak = employee_client.get(url, headers={"If-None-Match": f'"x", W/{etag}'})
    assert weak.status_code == 304
    other = employee_client.get(url, headers={"If-None-Match": '"something-else"'})
    assert other.status_code == 200
    # A new picture gets a new ETag.
    put_logo(client, url, image_bytes(color=(1, 2, 3)))
    changed = employee_client.get(url, headers={"If-None-Match": etag})
    assert changed.status_code == 200
    assert changed.headers["etag"] != etag


def test_only_admins_change_logos(client, employee_client, anon_client, service):
    url = f"{SERVICES}/{service['id']}/logo"
    assert put_logo(employee_client, url, image_bytes()).status_code == 403
    assert put_logo(anon_client, url, image_bytes()).status_code == 401
    put_logo(client, url, image_bytes())
    assert employee_client.delete(url).status_code == 403
    assert anon_client.get(url).status_code == 401
    assert employee_client.get(url).status_code == 200


def test_logo_of_unknown_owner_is_404(client):
    for url in (f"{CATEGORIES}/999999/logo", f"{SERVICES}/999999/logo"):
        assert put_logo(client, url, image_bytes()).status_code == 404
        assert client.get(url).status_code == 404
        assert client.delete(url).status_code == 404


def test_logo_changes_are_audited(client, admin_user, category, db_session):
    url = f"{CATEGORIES}/{category['id']}/logo"
    version = put_logo(client, url, image_bytes()).json()["logo_version"]
    client.delete(url)
    client.delete(url)  # nothing to remove: no second entry
    rows = db_session.execute(
        select(AuditLog.action, AuditLog.user_id, AuditLog.details)
        .where(
            AuditLog.entity_type == "service_category",
            AuditLog.entity_id == category["id"],
            AuditLog.action.like("%logo%"),
        )
        .order_by(AuditLog.id)
    ).all()
    assert [r.action for r in rows] == [
        "service_category_logo_set",
        "service_category_logo_removed",
    ]
    assert all(r.user_id == admin_user.id for r in rows)
    assert f'"logo_version": {version}' in rows[0].details


# ---------- most used first ----------


@pytest.fixture
def usage(client, db_session, make_customer):
    """Revenue: Income (3 recent jobs), Caste (1 recent + 2 cancelled),
    Domicile (1 job 120 days ago). Transport: Licence (2 recent)."""
    customer = make_customer()
    revenue = make_category(client, "Revenue", "REVENUE", sort_order=1)
    transport = make_category(client, "Transport", "TRANSPORT", sort_order=2)
    services = {
        "income": make_svc(client, revenue, "Income Certificate", "INCOME"),
        "caste": make_svc(client, revenue, "Caste Certificate", "CASTE"),
        "domicile": make_svc(
            client, revenue, "Domicile Certificate", "DOMICILE", sort_order=0
        ),
        "licence": make_svc(client, transport, "Licence Renewal", "LICENCE"),
    }

    def jobs(key, n, days_ago=0, status=None, delta=None):
        for _ in range(n):
            job = client.post(
                f"{API}/jobs",
                json={
                    "customer_id": customer.id,
                    "service_id": services[key]["id"],
                    "title": "T",
                },
            )
            assert job.status_code == 201, job.text
            values = {"created_at": func.now() - (delta or timedelta(days=days_ago))}
            if status:
                values["status"] = status
            db_session.execute(
                update(Job).where(Job.id == job.json()["id"]).values(**values)
            )
        db_session.flush()

    jobs("income", 3, days_ago=5)
    jobs("caste", 1, days_ago=1)
    jobs("caste", 2, days_ago=1, status="cancelled")
    jobs("domicile", 1, days_ago=120)
    jobs("licence", 2, days_ago=30)
    return {
        "revenue": revenue,
        "transport": transport,
        "services": services,
        "jobs": jobs,
    }


def counts(c, url, **params):
    return {i["name"]: i["recent_job_count"] for i in c.get(url, params=params).json()}


def names(c, url, **params):
    return [i["name"] for i in c.get(url, params=params).json()]


def test_recent_job_counts(employee_client, usage):
    assert counts(employee_client, SERVICES) == {
        "Income Certificate": 3,
        "Caste Certificate": 1,  # cancelled jobs not counted
        "Domicile Certificate": 0,  # outside the 90 days
        "Licence Renewal": 2,
    }
    assert counts(employee_client, CATEGORIES) == {"Revenue": 4, "Transport": 2}
    one = employee_client.get(f"{SERVICES}/{usage['services']['income']['id']}")
    assert one.json()["recent_job_count"] == 3


def test_popular_sort(employee_client, usage):
    assert names(employee_client, SERVICES, sort="popular") == [
        "Income Certificate",
        "Licence Renewal",
        "Caste Certificate",
        "Domicile Certificate",
    ]
    revenue_id = usage["revenue"]["id"]
    assert names(employee_client, SERVICES, sort="popular", category_id=revenue_id) == [
        "Income Certificate",
        "Caste Certificate",
        "Domicile Certificate",
    ]
    assert names(employee_client, CATEGORIES, sort="popular") == [
        "Revenue",
        "Transport",
    ]
    # The default order is unchanged: category order, then service order/name.
    assert names(employee_client, SERVICES) == [
        "Caste Certificate",
        "Domicile Certificate",
        "Income Certificate",
        "Licence Renewal",
    ]
    assert names(employee_client, SERVICES, sort="default") == names(
        employee_client, SERVICES
    )
    assert employee_client.get(SERVICES, params={"sort": "newest"}).status_code == 422
    assert employee_client.get(CATEGORIES, params={"sort": "x"}).status_code == 422


def test_popular_category_order_follows_its_services(client, usage):
    usage["jobs"]("licence", 5, days_ago=2)
    assert names(client, CATEGORIES, sort="popular") == ["Transport", "Revenue"]
    assert names(client, CATEGORIES) == ["Revenue", "Transport"]


def test_popular_ties_fall_back_to_sort_order_then_name_then_id(client):
    cat = make_category(client, "Misc", "MISC")
    make_svc(client, cat, "Zeta Service", "ZETA", sort_order=0)
    make_svc(client, cat, "Alpha Service", "ALPHA", sort_order=5)
    make_svc(client, cat, "Beta Service", "BETA", sort_order=0)
    assert names(client, SERVICES, sort="popular") == [
        "Beta Service",
        "Zeta Service",
        "Alpha Service",
    ]


def test_90_day_window_edges(client, usage):
    """now() is the same for the whole test transaction, so the edges are
    exact: a job made exactly 90 days ago counts, one a second older does
    not."""
    jobs = usage["jobs"]
    jobs("domicile", 1, delta=timedelta(days=90))
    jobs("domicile", 1, delta=timedelta(days=90, seconds=1))
    jobs("domicile", 1, delta=timedelta(days=89, hours=23))
    assert counts(client, SERVICES)["Domicile Certificate"] == 2


def test_counts_are_centre_wide(client, make_user, make_client, usage):
    """An employee with no jobs of their own sees the same numbers."""
    stranger = make_client(make_user("employee"))
    assert counts(stranger, SERVICES) == counts(client, SERVICES)
    assert counts(stranger, CATEGORIES) == {"Revenue": 4, "Transport": 2}


def test_only_active_services_count_for_their_category(client, usage):
    """Owner decision (review N-3): a service no longer offered does not
    lift its department."""
    income = usage["services"]["income"]
    client.patch(f"{SERVICES}/{income['id']}", json={"is_active": False})
    assert counts(client, CATEGORIES) == {"Revenue": 1, "Transport": 2}
    assert names(client, CATEGORIES, sort="popular") == ["Transport", "Revenue"]
    # The service itself still shows its own number.
    assert counts(client, SERVICES)["Income Certificate"] == 3
    assert "Income Certificate" not in names(client, SERVICES, active=True)
    client.patch(f"{SERVICES}/{income['id']}", json={"is_active": True})
    assert counts(client, CATEGORIES)["Revenue"] == 4
