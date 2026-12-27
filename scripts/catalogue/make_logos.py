"""Draw the emoji logos used by srs_catalogue.json (macOS: Apple Color Emoji).

Usage (from backend/): uv run python ../scripts/catalogue/make_logos.py ~/csc-crm-trial/logos
Writes PNGs into <logos>/srs/. The client's own logos stay in <logos>/.
"""

import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

EMOJI = {
    "employment-card": "💼",
    "ddsy": "🏥",
    "other-certificate": "📄",
    "tenant": "🏠",
    "police-other": "👮",
    "uan": "🆔",
    "pf-transfer": "🔄",
    "address-update": "🏡",
    "mobile-update": "📱",
    "lost-card": "🔍",
    "correction": "✏️",
    "shifting": "📦",
    "changes": "📝",
    "pan-change": "🖊️",
    "tax-filing": "🧾",
    "gst": "🏢",
    "pf-esis": "🏭",
    "passport-renewal": "🔁",
    "indian-pcc": "✅",
    "cdc": "⚓",
    "visa": "🌍",
    "loan": "🏦",
    "health-insurance": "🩺",
    "accident-insurance": "🩹",
    "travel-insurance": "🧳",
    "home-insurance": "🏘️",
    "fire-insurance": "🔥",
    "marine-insurance": "🚢",
    "air-ticket": "✈️",
    "train-ticket": "🚆",
    "trip": "🗺️",
    "bus": "🚌",
    "water-bill": "💧",
    "other-bill": "🧾",
    "vi-new": "🚗",
    "vi-renewal": "🛡️",
    "vi-claim": "📑",
    "vi-transfer": "🤝",
}
FONT = "/System/Library/Fonts/Apple Color Emoji.ttc"


def main() -> None:
    out = Path(sys.argv[1]).expanduser() / "srs"
    out.mkdir(parents=True, exist_ok=True)
    font = ImageFont.truetype(FONT, 160)
    for name, char in EMOJI.items():
        im = Image.new("RGBA", (200, 200), (0, 0, 0, 0))
        ImageDraw.Draw(im).text(
            (100, 100), char, font=font, embedded_color=True, anchor="mm"
        )
        box = im.getbbox()
        if box:
            im = im.crop(box)
            side = max(im.size) + 16
            canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
            canvas.paste(im, ((side - im.width) // 2, (side - im.height) // 2))
            im = canvas.resize((256, 256))
        im.save(out / f"{name}.png")
    print(f"{len(EMOJI)} logos in {out}")


if __name__ == "__main__":
    main()
