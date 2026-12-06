#!/usr/bin/env python3
"""Make SAMPLE document images for the staff trial (Phase 6.8).

Plain cards marked "SAMPLE - NOT A REAL DOCUMENT" with the fake customers'
made-up details. They do not copy any government design. Each card also
carries the values in a form the test OCR provider (OCR_PROVIDER=fake)
reads, so staff see what automatic reading will look like: fields filled
in, one doubtful value highlighted, and one card that cannot be read at all.

    cd backend && uv run python ../scripts/trial/make_sample_documents.py [folder]

The default folder is ~/csc-crm-trial/sample-documents. Needs Pillow (the
backend already has it).
"""

from __future__ import annotations

import datetime as dt
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path.home() / "csc-crm-trial" / "sample-documents"

# file name, card title, OCR fields {key: (value, confidence)}; None = unreadable.
# Fake numbers: Aadhaar numbers never start with 0; these do.
SAMPLES = [
    ("01-aadhaar-vinod-sawant.png", "Aadhaar card", {
        "name": ("Vinod Sawant", 0.98),
        "date_of_birth": ("14-03-1986", 0.95),
        "aadhaar_number": ("0123 4567 8901", 0.97),
        "address": ("House 12, Sample Ward, Mapusa, Goa 403507", 0.91),
    }),
    ("02-photo-vinod-sawant.png", "Passport-size photo", {}),
    ("03-pan-leena-kerkar.png", "PAN card", {
        "name": ("Leena Kerkar", 0.97),
        "father_name": ("Ramesh Kerkar", 0.62),  # doubtful: shown highlighted
        "date_of_birth": ("02-11-1991", 0.94),
        "pan_number": ("ZZZPK0001Z", 0.96),
    }),
    ("04-address-proof-leena-kerkar.png", "Address proof (electricity bill)", {
        "name": ("Leena Kerkar", 0.96),
        "address": ("Flat 3, Sample Towers, Panaji, Goa 403001", 0.88),
    }),
    ("05-rc-ravi-kamat.png", "Registration certificate (RC)", {
        "registration_number": ("GA03T1002", 0.99),
        "owner_name": ("Ravi Kamat", 0.97),
        "chassis_number": ("MA1TRIAL000000102", 0.93),
        "engine_number": ("ENG0000102", 0.92),
    }),
    ("06-insurance-ravi-kamat.png", "Vehicle insurance policy", {
        "policy_number": ("SAMPLE-POL-000102", 0.95),
        "valid_until": ((dt.date.today() + dt.timedelta(days=365)).strftime("%d-%m-%Y"), 0.9),
    }),
    # A new vehicle: after reading, it is added to the customer by itself.
    ("07-rc-new-vehicle-anil-morajkar.png", "Registration certificate (RC)", {
        "registration_number": ("GA04T2010", 0.98),
        "owner_name": ("Anil Morajkar", 0.96),
        "chassis_number": ("MA1TRIAL000002010", 0.94),
        "engine_number": ("ENG0002010", 0.9),
    }),
    # No values: like a blurred photo, staff type what OCR could not read.
    ("08-unreadable-photo.png", "Aadhaar card (blurred photo)", None),
]


def font(size: int):
    for name in ("Helvetica.ttc", "Arial.ttf", "DejaVuSans.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default(size)


def card(title: str, fields: dict | None) -> Image.Image:
    img = Image.new("RGB", (1000, 640), "white")
    d = ImageDraw.Draw(img)
    d.rectangle([8, 8, 991, 631], outline="#555555", width=4)
    d.rectangle([8, 8, 991, 90], fill="#b00020")
    d.text((30, 26), "SAMPLE - NOT A REAL DOCUMENT", fill="white", font=font(38))
    d.text((30, 110), title, fill="#111111", font=font(40))
    d.text((30, 160), "For the CSC CRM staff trial only. Made-up details.", fill="#555555",
           font=font(22))
    y = 220
    if fields is None:
        d.text((30, y), "(blurred - cannot be read)", fill="#999999", font=font(30))
    elif not fields:
        d.rectangle([30, y, 230, y + 250], outline="#999999", width=3)
        d.text((60, y + 110), "PHOTO", fill="#999999", font=font(34))
    for key, (value, _confidence) in (fields or {}).items():
        d.text((30, y), key.replace("_", " ").capitalize() + ":", fill="#555555", font=font(26))
        d.text((330, y), value, fill="#111111", font=font(30))
        y += 60
    # Diagonal watermark.
    mark = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(mark).text((120, 300), "SAMPLE", fill=(176, 0, 32, 60), font=font(200))
    img = Image.alpha_composite(img.convert("RGBA"), mark.rotate(20)).convert("RGB")
    return img


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    for name, title, fields in SAMPLES:
        path = OUT / name
        card(title, fields).save(path, "PNG")
        if fields:
            script = {"fields": {k: [v, c] for k, (v, c) in fields.items()},
                      "raw_text": f"SAMPLE {title}"}
            # The test OCR provider reads this from the end of the file;
            # image viewers ignore bytes after the PNG's last chunk.
            with path.open("ab") as out:
                out.write(b"FAKEOCR:" + json.dumps(script).encode())
        print(path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
