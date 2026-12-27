"""Do the e-Challan and electricity sites open from this server?

Run by "infra/server/setup.sh sites", inside the worker's image, with the same
code and browser View challan and the electricity bills use. Nothing is sent
that belongs to anyone: a made-up vehicle number is typed but never submitted
(it stops at the CAPTCHA picture), and the electricity site is asked for the
account number 00000000000, which it does not know. Nothing is paid.

Some government sites refuse computers in data centres. Then those two parts
of the CRM do not work from this server, and it is better to know that while
the server can still be returned.
"""

import sys
import time

from app.core.config import get_settings
from app.services.integration.challan import ChallanSiteError, make_provider
from app.services.integration.electricity import (
    NOT_FOUND,
    ElectricitySiteError,
    get_provider,
)

NO_VEHICLE = "GA00ZZ0000"
NO_ACCOUNT = "00000000000"


def challan() -> str | None:
    """None when the site opened and showed its CAPTCHA, else what went wrong."""
    if get_settings().challan_provider != "echallan":
        return "CHALLAN_PROVIDER is not echallan in the settings file."
    provider = make_provider()
    try:
        session = provider.open(NO_VEHICLE)
        try:
            session.captcha()
        finally:
            session.close()
    except ChallanSiteError as exc:
        return str(exc)
    finally:
        provider.shutdown()
    return None


def electricity() -> str | None:
    """None when the site answered that it does not know the number."""
    if get_settings().effective_electricity_provider != "goa":
        return "ELECTRICITY_PROVIDER is not goa in the settings file."
    try:
        get_provider().find(NO_ACCOUNT)
    except ElectricitySiteError as exc:
        return None if str(exc) == NOT_FOUND else str(exc)
    return None


def main() -> int:
    bad = 0
    for name, check in (("e-Challan site", challan), ("Electricity site", electricity)):
        started = time.monotonic()
        problem = check()
        took = f"{time.monotonic() - started:.0f} s"
        if problem is None:
            print(f"OK      {name} opens from this server ({took})")
        else:
            bad += 1
            print(f"FAILED  {name} ({took}): {problem}")
    if bad:
        print("Try again in an hour: these sites are sometimes down for everyone.")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
