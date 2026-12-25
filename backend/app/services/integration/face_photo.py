"""Finding the person's photo in a picture, for the customer's profile picture.

- Only *where* a face is: nothing here knows, compares or stores who it is.
- Everything runs on this machine, on the CPU: OpenCV with the YuNet model
  (232 KB, MIT licence, from OpenCV's own model zoo, commit 26cc381e). The
  model file is part of this repository, next to its licence, and its
  SHA-256 is checked before loading; nothing is ever downloaded.
- Cards are often scanned sideways, so every page is tried at the four right
  angles. The eyes must be above the mouth, and the best score wins.
- A card can print the photo a second time, small (a "ghost"). Two faces of
  about the same size mean two people: then nobody is chosen.

Nothing here logs. A picture that cannot be used gives None, never a guess.
"""

import hashlib
import threading
from dataclasses import dataclass
from pathlib import Path

MODEL = Path(__file__).parent / "models" / "face_detection_yunet_2026may.onnx"
MODEL_SHA256 = "ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0"

MIN_SCORE = 0.8  # below this it is as often a stamp or a pattern as a face
MIN_FACE = 40  # px, height in the page: smaller is only a smudge when shown
# The model finds faces of about 10 to 300 px: a page is looked at in these
# sizes (longer side), so a small photo on an A4 page and a passport-size
# photo filling the picture are both found.
SIDES = (1280, 640, 320)
ANGLES = (0, 90, 270, 180)
MAX_SIDE = 3000  # px, a larger page is made this size first
SAME_SIZE = 0.7  # a second face this big (of the largest) is another person

# The square cut out, in face heights. A card's photo ends close to the head
# and the card's print starts next to it; a picture taken by staff has room.
CARD_CROP = 1.5
PICTURE_CROP = 2.2

_detector = None
_lock = threading.Lock()  # the detector keeps its input size between calls


@dataclass(frozen=True)
class Face:
    x: float
    y: float
    width: float
    height: float
    score: float


class FaceModelError(RuntimeError):
    """The model file is missing or changed."""


def verify_model() -> str:
    """Path of the model after checking its SHA-256. Also run while building
    the Docker image."""
    if (
        not MODEL.is_file()
        or hashlib.sha256(MODEL.read_bytes()).hexdigest() != MODEL_SHA256
    ):
        raise FaceModelError("The face model could not be loaded.")
    return str(MODEL)


def _load():
    global _detector
    if _detector is None:
        import cv2

        cv2.utils.logging.setLogLevel(cv2.utils.logging.LOG_LEVEL_ERROR)
        _detector = cv2.FaceDetectorYN.create(
            verify_model(), "", (320, 320), MIN_SCORE, 0.3, 50
        )
    return _detector


def _look(image, side: int) -> list[Face]:
    """Upright faces in an RGB picture looked at in one size."""
    import numpy as np
    from PIL import Image

    scale = side / max(image.size)
    if scale < 1:
        size = (
            max(1, round(image.width * scale)),
            max(1, round(image.height * scale)),
        )
        image = image.resize(size, Image.Resampling.BILINEAR)
    else:
        scale = 1.0
    pixels = np.ascontiguousarray(np.asarray(image)[:, :, ::-1])
    with _lock:
        detector = _load()
        detector.setInputSize((pixels.shape[1], pixels.shape[0]))
        _, rows = detector.detect(pixels)
    faces = []
    for row in [] if rows is None else rows:
        x, y, width, height, *points, score = (float(v) for v in row)
        eyes, mouth = (points[1] + points[3]) / 2, (points[7] + points[9]) / 2
        if mouth - eyes < 0.2 * height:
            continue  # sideways or upside down
        faces.append(Face(x / scale, y / scale, width / scale, height / scale, score))
    return faces


def faces_in(image) -> list[Face]:
    """The upright faces of the size that shows the clearest one, largest
    first."""
    found = [f for f in (_look(image, side) for side in SIDES) if f]
    if not found:
        return []
    best = max(found, key=lambda faces: max(f.score for f in faces))
    return sorted(best, key=lambda f: f.height, reverse=True)


def _cut(image, face: Face, crop: float):
    """The square around a face, moved (or made smaller) to stay inside."""
    side = round(min(face.height * crop, *image.size))
    left = round(face.x + (face.width - side) / 2)
    top = round(face.y + (face.height - side) / 2)
    left = min(max(left, 0), image.width - side)
    top = min(max(top, 0), image.height - side)
    return image.crop((left, top, left + side, top + side))


def _turn(page, angle: int):
    return page.rotate(angle, expand=True) if angle else page


def from_document(pages):
    """The person's photo on the first page that has one: a square RGB
    picture, or None (no face, too small, or more than one person)."""
    for page in pages:
        page.thumbnail((MAX_SIDE, MAX_SIDE))
        turned = []
        for angle in ANGLES:
            faces = faces_in(_turn(page, angle))
            if faces:
                turned.append((faces[0].score, angle, faces))
        if not turned:
            continue
        _, angle, faces = max(turned, key=lambda t: t[0])
        largest = faces[0]
        if largest.height < MIN_FACE or any(
            f.height > SAME_SIZE * largest.height for f in faces[1:]
        ):
            return None
        return _cut(_turn(page, angle), largest, CARD_CROP)
    return None


def from_picture(image):
    """A picture chosen by staff: a square around the largest face, or the
    middle of the picture when no face is found."""
    faces = faces_in(image)
    if faces:
        return _cut(image, faces[0], PICTURE_CROP)
    side = min(image.size)
    left, top = (image.width - side) // 2, (image.height - side) // 2
    return image.crop((left, top, left + side, top + side))
