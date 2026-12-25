"""Drawn faces and cards with a drawn face: nobody's picture. The face is
plain enough to draw and still found by the real face finder."""

import io
import json

from PIL import Image, ImageDraw, ImageFilter

SKIN = (196, 148, 116)
HAIR = (38, 28, 24)
BACKDROP = (222, 230, 238)


def _shade(colour, factor):
    return tuple(int(v * factor) for v in colour)


def face(width: int = 300, shirt=(70, 90, 130), backdrop=BACKDROP) -> Image.Image:
    """A passport-size photo of nobody, ``width`` x 1.25 ``width``."""
    height, k = round(width * 1.25), 4
    s = width / 300 * k
    image = Image.new("RGB", (width * k, height * k), backdrop)
    draw = ImageDraw.Draw(image)

    def oval(x0, y0, x1, y1, colour):
        draw.ellipse([x0 * s, y0 * s, x1 * s, y1 * s], fill=colour)

    def line(points, colour, thickness):
        draw.line(
            [v * s for v in points], fill=colour, width=max(1, int(thickness * s))
        )

    oval(10, 290, 290, 520, shirt)
    draw.rectangle([118 * s, 235 * s, 182 * s, 320 * s], fill=_shade(SKIN, 0.86))
    oval(66, 40, 234, 250, HAIR)
    oval(58, 130, 84, 185, _shade(SKIN, 0.9))
    oval(216, 130, 242, 185, _shade(SKIN, 0.9))
    oval(74, 66, 226, 276, SKIN)
    draw.pieslice([70 * s, 40 * s, 230 * s, 190 * s], 180, 360, fill=HAIR)
    oval(84, 96, 216, 190, SKIN)
    for x in (115, 185):
        line((x - 22, 140, x, 133, x + 22, 140), HAIR, 7)
        oval(x - 18, 150, x + 18, 170, (240, 238, 234))
        oval(x - 9, 150, x + 9, 169, (48, 32, 26))
        oval(x - 3, 154, x + 2, 159, (250, 250, 250))
        draw.arc(
            [(x - 19) * s, 147 * s, (x + 19) * s, 172 * s],
            180,
            360,
            fill=_shade(SKIN, 0.45),
            width=max(1, int(3 * s)),
        )
    line((146, 165, 140, 200), _shade(SKIN, 0.82), 4)
    oval(132, 194, 168, 214, _shade(SKIN, 0.88))
    oval(137, 203, 146, 211, _shade(SKIN, 0.5))
    oval(154, 203, 163, 211, _shade(SKIN, 0.5))
    oval(120, 226, 180, 246, (150, 74, 70))
    line((122, 236, 178, 236), (96, 40, 40), 3)
    image = image.resize((width, height), Image.Resampling.LANCZOS)
    return image.filter(ImageFilter.GaussianBlur(0.8 * width / 300))


def card(*, photo: bool = True, shirt=(70, 90, 130)) -> Image.Image:
    """An identity card with FAKE print, with or without a photo."""
    image = Image.new("RGB", (1600, 1000), (250, 250, 246))
    if photo:
        image.paste(face(300, shirt=shirt), (80, 250))
    draw = ImageDraw.Draw(image)
    for row in range(6):
        draw.text(
            (460, 280 + row * 60), "FAKE CARD 1234 5678", (20, 20, 20), font_size=36
        )
    return image


def a4(picture: Image.Image) -> Image.Image:
    """The card small on a scanned page."""
    page = Image.new("RGB", (1654, 2339), "white")
    page.paste(picture.resize((680, 425)), (100, 1700))
    return page


def png(image: Image.Image, **fields) -> bytes:
    """As a file; ``fields`` are what the fake OCR provider then reads."""
    out = io.BytesIO()
    image.save(out, format="PNG")
    script = {"fields": {k: [v, 0.95] for k, v in fields.items()}, "raw_text": "FAKE"}
    return out.getvalue() + (
        b"FAKEOCR:" + json.dumps(script).encode() if fields else b""
    )
