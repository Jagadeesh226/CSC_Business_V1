import os
from collections.abc import Iterator
from functools import lru_cache
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import Session, sessionmaker

BACKEND_DIR = Path(__file__).resolve().parents[2]
load_dotenv(BACKEND_DIR / ".env")

# The engine is created on first use rather than at import time, so the app
# (and the OpenAPI export) can be imported without a configured database.
SessionLocal = sessionmaker(autoflush=False)

# Database connections of one process. app/core/turns.py lets in fewer
# requests than this at a time, so none ever waits for a connection.
POOL_SIZE = 10
MAX_OVERFLOW = 5
CONNECTIONS = POOL_SIZE + MAX_OVERFLOW


@lru_cache(maxsize=1)
def get_engine() -> Engine:
    database_url = os.getenv("DATABASE_URL")
    if not database_url:
        raise RuntimeError("DATABASE_URL is not configured.")
    # Fail fast instead of hanging for minutes on an unreachable database,
    # and notice a dead connection within about a minute.
    return create_engine(
        database_url,
        pool_size=POOL_SIZE,
        max_overflow=MAX_OVERFLOW,
        pool_pre_ping=True,
        # Error messages must not carry the values sent (an Aadhaar number,
        # a password hash): they end up in logs.
        hide_parameters=True,
        connect_args={
            "connect_timeout": 5,
            "keepalives": 1,
            "keepalives_idle": 30,
            "keepalives_interval": 10,
            "keepalives_count": 3,
        },
    )


def get_db() -> Iterator[Session]:
    """FastAPI dependency: one session per request, rolled back on error."""
    db = SessionLocal(bind=get_engine())
    try:
        yield db
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
