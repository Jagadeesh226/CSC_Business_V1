"""Synthetic, FAKE document images for the local OCR engine tests.

Every name, number and address here is made up. The layouts only imitate
the general arrangement of each card type (labels, order), drawn with
Pillow's bundled font so the images are the same on every machine.
"""

import io
import random

import segno
from PIL import Image, ImageDraw, ImageFont

from app.services.integration import aadhaar_qr
from app.services.integration.ocr_validators import verhoeff_digit

FAKE_AADHAAR = "2345 6789 012" + verhoeff_digit("23456789012")
FAKE_AADHAAR_DIGITS = FAKE_AADHAAR.replace(" ", "")
FAKE_PAN = "ABCPV1234K"
FAKE_DL = "KA01 20190001234"
FAKE_REG = "KA01AB1234"
FAKE_CHASSIS = "MA3FJEB1S00123456"
FAKE_ENGINE = "K12MN1234567"

QR_FIELDS = {
    "indicator": "3",
    "reference_id": FAKE_AADHAAR_DIGITS[-4:] + "20260101120000123",
    "name": "Asha Verma",
    "dob": "14-08-1991",
    "gender": "F",
    "care_of": "D/O Ramesh Verma",
    "district": "Bengaluru Urban",
    "landmark": "Near Lake Park",
    "house": "12",
    "location": "MG Layout",
    "pincode": "560001",
    "post_office": "Shanthinagar",
    "state": "Karnataka",
    "street": "2nd Cross",
    "sub_district": "Bengaluru South",
    "vtc": "Bengaluru",
}


def font(size: int = 34):
    return ImageFont.load_default(size=size)


def card(
    lines: list[str], size=(1000, 630), top=40, gap=70, fsize=34, ink=(20, 20, 20)
) -> Image.Image:
    image = Image.new("RGB", size, (250, 250, 245))
    draw = ImageDraw.Draw(image)
    draw.rectangle([0, 0, size[0], 18], fill=(230, 120, 40))
    for i, text in enumerate(lines):
        draw.text((40, top + gap * i), text, fill=ink, font=font(fsize))
    return image


def png(image: Image.Image) -> bytes:
    out = io.BytesIO()
    image.save(out, format="PNG")
    return out.getvalue()


def jpeg(image: Image.Image, exif_orientation: int | None = None) -> bytes:
    out = io.BytesIO()
    exif = Image.Exif()
    if exif_orientation:
        exif[0x0112] = exif_orientation
    image.save(out, format="JPEG", quality=92, exif=exif)
    return out.getvalue()


def aadhaar_front(number: str = FAKE_AADHAAR) -> Image.Image:
    return card(
        [
            "GOVERNMENT OF INDIA",
            "",
            "Asha Verma",
            "DOB: 14/08/1991",
            "FEMALE",
            "",
            number,
        ]
    )


def aadhaar_back() -> Image.Image:
    return card(
        [
            "Unique Identification Authority of India",
            "Address:",
            "D/O Ramesh Verma, 12, 2nd Cross,",
            "MG Layout, Bengaluru,",
            "Karnataka - 560001",
            "",
            FAKE_AADHAAR,
        ]
    )


def secure_qr_number(
    fields: dict | None = None, version: str | None = "V2", photo_bytes: int = 0
) -> str:
    """``photo_bytes``: a random (fixed seed) fake photo of that size, to make
    a QR as large as real ones."""
    extra = {}
    if photo_bytes:
        extra["photo"] = random.Random(7).randbytes(photo_bytes)
    return aadhaar_qr.encode_for_tests(fields or QR_FIELDS, version=version, **extra)


def with_qr(
    image: Image.Image, number: str, box: int = 560, error: str = "m"
) -> Image.Image:
    """A copy of ``image`` widened with the QR on the right."""
    qr = segno.make(number, mode="numeric", error=error, micro=False)
    buf = io.BytesIO()
    qr.save(buf, kind="png", scale=1, border=4)
    code = Image.open(buf).convert("RGB")
    code = code.resize((box, box), Image.Resampling.NEAREST)
    out = Image.new(
        "RGB", (image.width + box + 40, max(image.height, box + 40)), "white"
    )
    out.paste(image, (0, 0))
    out.paste(code, (image.width + 20, 20))
    return out


def pan_card(ink=(20, 20, 20)) -> Image.Image:
    return card(
        ink=ink,
        lines=[
            "INCOME TAX DEPARTMENT     GOVT. OF INDIA",
            "Permanent Account Number Card",
            FAKE_PAN,
            "Name",
            "ASHA VERMA",
            "Father's Name",
            "RAMESH VERMA",
            "Date of Birth",
            "14/08/1991",
        ],
        size=(1000, 720),
        gap=72,
    )


def dl_card() -> Image.Image:
    return card(
        [
            "Indian Union Driving Licence",
            "Issued by Karnataka",
            f"DL No: {FAKE_DL}",
            "Name: Asha Verma",
            "Date of Birth: 14-08-1991",
            "Issue Date: 05-03-2019",
            "Valid Till: 04-03-2039",
        ]
    )


def rc_card(ink=(20, 20, 20)) -> Image.Image:
    return card(
        ink=ink,
        lines=[
            "Certificate of Registration",
            f"Regn. No: {FAKE_REG}",
            "Owner Name: Asha Verma",
            f"Chassis No: {FAKE_CHASSIS}",
            f"Engine No: {FAKE_ENGINE}",
            "Vehicle Class: MOTOR CAR (LMV)",
            "Regn. Date: 10-01-2020",
        ],
    )


def rc_smart_card() -> Image.Image:
    """The newer RC card's front: small labels above their values, in
    columns, so another column's label or value often comes between a label
    and its own value. "Owner Serial" is printed over two lines beside the
    chassis number, and the address beside the emission norm. Fake values."""
    image = Image.new("RGB", (1400, 880), (244, 246, 240))
    draw = ImageDraw.Draw(image)
    small, big = font(24), font(32)
    title = "Indian Union Vehicle Registration Certificate"
    draw.text((330, 24), title, fill=(20, 20, 20), font=font(34))
    draw.text((560, 74), "Issued by Karnataka", fill=(20, 20, 20), font=small)
    for x, y, text, size in (
        (40, 140, "Regn. Number", small),
        (480, 140, "Date of Regn.", small),
        (860, 140, "Regn. Validity", small),
        (40, 176, FAKE_REG, big),
        (480, 176, "10-01-2020", big),
        (860, 176, "09-01-2035", big),
        (40, 250, "Chassis Number", small),
        (1240, 262, "Owner", small),
        (40, 286, FAKE_CHASSIS, big),
        (1240, 296, "Serial", small),
        (1260, 332, "1", big),
        (40, 366, "Engine / Motor Number", small),
        (40, 402, FAKE_ENGINE, big),
        (40, 476, "Owner Name", small),
        (40, 512, "ASHA VERMA", big),
        (
            40,
            574,
            "Son / Wife / Daughter of (In case of Individual Owner)",
            small,
        ),
        (1060, 590, "Fuel", small),
        (40, 612, "RAVI VERMA", big),
        (1060, 626, "PETROL", big),
        (40, 690, "Address", small),
        (1060, 704, "Emission Norms", small),
        (40, 728, "H NO 123 MG ROAD, SAMPLE NAGAR,", big),
        (1060, 744, "BHARAT STAGE VI", big),
        (40, 782, "BENGALURU, KA, 560001", big),
    ):
        draw.text((x, y), text, fill=(20, 20, 20), font=size)
    return image


def pdf(images: list[Image.Image]) -> bytes:
    out = io.BytesIO()
    images[0].save(
        out, format="PDF", save_all=True, append_images=images[1:], resolution=150
    )
    return out.getvalue()


def labelled_card(title: str, rows: list[tuple[str, str]]) -> Image.Image:
    """Like the trial's sample cards: "Label:" on the left, the value at
    x=330 (a long value may wrap onto following lines), and a pale diagonal
    "SAMPLE" watermark across the values."""
    image = Image.new("RGB", (1000, 640), "white")
    draw = ImageDraw.Draw(image)
    draw.rectangle([8, 8, 991, 631], outline="#555555", width=4)
    draw.rectangle([8, 8, 991, 90], fill="#b00020")
    draw.text((30, 26), "SAMPLE - NOT A REAL DOCUMENT", fill="white", font=font(38))
    draw.text((30, 110), title, fill="#111111", font=font(40))
    y = 220
    for label, value in rows:
        if label:
            draw.text((30, y), label + ":", fill="#555555", font=font(26))
        draw.text((330, y), value, fill="#111111", font=font(30))
        y += 60
    mark = Image.new("RGBA", image.size, (0, 0, 0, 0))
    ImageDraw.Draw(mark).text(
        (120, 300), "SAMPLE", fill=(176, 0, 32, 60), font=font(200)
    )
    return Image.alpha_composite(image.convert("RGBA"), mark.rotate(20)).convert("RGB")


def transparent_card() -> Image.Image:
    """Dark text on a fully transparent background (a cropped scan)."""
    image = Image.new("RGBA", (1000, 400), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.text((40, 60), f"Regn. No: {FAKE_REG}", fill=(10, 10, 10, 255), font=font(36))
    draw.text(
        (40, 160), f"Chassis No: {FAKE_CHASSIS}", fill=(10, 10, 10, 255), font=font(36)
    )
    return image


FADED_INK = (208, 208, 208)  # a faded thermal slip or light photocopy


def photo_like(image: Image.Image, seed: int = 3) -> Image.Image:
    """Blurred, noisy, slightly dim: like a quick phone photo."""
    from PIL import ImageFilter

    rng = random.Random(seed)
    blurred = image.filter(ImageFilter.GaussianBlur(1.4)).convert("L")
    noisy = blurred.point(lambda v: v)
    pixels = noisy.load()
    for y in range(noisy.height):
        for x in range(noisy.width):
            pixels[x, y] = max(
                0, min(255, int(pixels[x, y] * 0.9) + rng.randint(-28, 28))
            )
    return noisy.convert("RGB")


# --- vehicle status screenshots (client Phase 5) ----------------------------

# FAKE vehicles. The owner names are starred, as vehicle-search apps show
# them; the reader must never use them.
SHOT_CAR = [
    ("Vehicle Number", "KA01AB1234"),
    ("Owner Name", "A***A V***A"),
    ("Registering Authority", "SAMPLE RTO, KARNATAKA"),
    ("Vehicle Class", "Motor Car(LMV)"),
    ("Fuel Type", "PETROL"),
    ("Emission Norm", "BHARAT STAGE VI"),
    ("Vehicle Age", "5 Years 2 Months"),
    ("Hypothecated", "Yes"),
    ("Vehicle Status", "ACTIVE"),
    ("Registration Date", "10-Jan-2020"),
    ("Fitness Valid UpTo", "09-Jan-2035"),
    ("Tax Valid UpTo", "09-Jan-2035"),
    ("Insurance Valid UpTo", "29-Jul-2027"),
    ("PUCC Valid Upto", "15-Mar-2027"),
]
# A goods vehicle: permits, and a label that wraps onto two lines.
SHOT_TRUCK = [
    ("Vehicle Number", "KA02CD5678"),
    ("Owner Name", "R****H K****R"),
    ("Vehicle Class", "Goods Carrier"),
    ("Fuel Type", "DIESEL"),
    ("Hypothecated", "No"),
    ("Vehicle Status", "ACTIVE"),
    ("Fitness Valid UpTo", "31-Aug-2027"),
    ("Insurance Valid UpTo", "12-Feb-2027"),
    ("Permit Valid UpTo", "30-Jun-2029"),
    ("National Permit Valid\nUpTo", "30-Jun-2027"),
]
# Another vehicle's screenshot (not the one being worked on).
SHOT_OTHER = [
    ("Vehicle Number", "KA03EF9012"),
    ("Owner Name", "S***A"),
    ("Insurance Valid UpTo", "01-Jan-2028"),
]


def status_screenshot(
    rows: list[tuple[str, str]], blur: float = 0, size=(900, 1500)
) -> Image.Image:
    """A phone screenshot of a vehicle-search app: white background, label
    left (grey), value right (dark), one row each. A label with "\\n" wraps
    onto a second line, its value beside the first."""
    from PIL import ImageFilter

    image = Image.new("RGB", size, "white")
    draw = ImageDraw.Draw(image)
    draw.rectangle([0, 0, size[0], 90], fill=(30, 90, 200))
    draw.text((30, 25), "Vehicle Details", fill="white", font=font(36))
    y = 130
    for label, value in rows:
        parts = label.split("\n")
        for i, part in enumerate(parts):
            draw.text((30, y + i * 38), part, fill=(90, 90, 90), font=font(28))
        draw.text((440, y), value, fill=(15, 15, 15), font=font(30))
        y += 38 * len(parts) + 34
    if blur:
        image = image.filter(ImageFilter.GaussianBlur(blur))
    return image
