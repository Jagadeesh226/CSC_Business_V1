"""Refuse to start a production server that is set up unsafely (Phase 6.7).

Runs when APP_ENV=production, for the API and the worker. Messages name the
setting, never its value.
"""

import os
from urllib.parse import urlparse

from app.core.config import Settings, get_settings
from app.core.storage import StorageNotConfigured, get_storage


class UnsafeConfiguration(RuntimeError):
    pass


def problems(settings: Settings) -> list[str]:
    found = []
    if not settings.cookie_secure:
        found.append("COOKIE_SECURE must be true (sign-in cookies only over HTTPS).")
    for origin in settings.cors_origin_list:
        parsed = urlparse(origin)
        if parsed.scheme != "https" or not parsed.netloc:
            found.append("CORS_ORIGINS may only list https:// addresses.")
            break
        if parsed.hostname in ("localhost", "127.0.0.1", "::1"):
            found.append("CORS_ORIGINS must not list localhost.")
            break
    if not os.getenv("DATABASE_URL"):
        found.append("DATABASE_URL must be set.")
    try:
        get_storage()
    except StorageNotConfigured as exc:
        found.append(str(exc))
    return found


def check_production(settings: Settings | None = None) -> None:
    settings = settings or get_settings()
    if not settings.is_production:
        return
    found = problems(settings)
    if found:
        raise UnsafeConfiguration(
            "Refusing to start with APP_ENV=production: " + " ".join(found)
        )
