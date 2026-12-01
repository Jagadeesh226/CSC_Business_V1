"""Production entrypoint for the API (Phase 6.7 step 7.4):

    python -m app.serve

Runs uvicorn behind the HTTPS proxy (Caddy):
- logs go through our own set-up from the first line (JSON in production)
  and uvicorn's access log stays off (it would write query strings);
- the client address is taken from X-Forwarded-For only when the request
  comes from FORWARDED_ALLOW_IPS (the proxy's network), so the sign-in
  lockout counts real addresses and nobody can fake one;
- no "server: uvicorn" header.

Settings: HOST (0.0.0.0), PORT (8000), WEB_CONCURRENCY (2 worker processes),
FORWARDED_ALLOW_IPS (127.0.0.1; a comma-separated list of addresses or
networks).
"""

import os

import uvicorn

from app.core.config import get_settings
from app.core.logging import configure_logging


def options() -> dict:
    return {
        "host": os.getenv("HOST", "0.0.0.0"),
        "port": int(os.getenv("PORT", "8000")),
        "workers": int(os.getenv("WEB_CONCURRENCY", "2")),
        "proxy_headers": True,
        "forwarded_allow_ips": os.getenv("FORWARDED_ALLOW_IPS", "127.0.0.1"),
        "access_log": False,
        "log_config": None,
        "server_header": False,
        "timeout_graceful_shutdown": 20,
    }


def main() -> None:
    settings = get_settings()
    configure_logging(settings.effective_log_format, settings.log_level)
    uvicorn.run("app.main:app", **options())


if __name__ == "__main__":
    main()
