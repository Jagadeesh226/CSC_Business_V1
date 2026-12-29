from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import DataError

from app.api.v1.router import api_router
from app.core.body_limit import UploadBodyLimit
from app.core.config import get_settings
from app.core.dependencies import DbSession
from app.core.logging import configure_logging
from app.core.request_context import RequestContext
from app.core.security_headers import SecurityHeaders
from app.core.startup_checks import check_production
from app.core.storage import StorageNotConfigured
from app.core.turns import RequestTurns
from app.schemas.ops import HealthReadiness, HealthStatus
from app.services import ops_service
from app.services.errors import ServiceError

_settings = get_settings()


@asynccontextmanager
async def lifespan(_: FastAPI):
    configure_logging(_settings.effective_log_format, _settings.log_level)
    check_production()
    yield


app = FastAPI(
    title="CSC Business CRM API",
    version="0.1.0",
    lifespan=lifespan,
    # The interactive docs are for development; the contract lives in
    # docs/contracts/openapi.json.
    docs_url=None if _settings.is_production else "/docs",
    redoc_url=None if _settings.is_production else "/redoc",
    openapi_url=None if _settings.is_production else "/openapi.json",
)

# Innermost: a request waits its turn only once it has arrived in full, so a
# slow sender never holds a place.
app.add_middleware(RequestTurns)
# Oversized requests are refused before any parsing.
app.add_middleware(UploadBodyLimit)
# Request ids, the request log and the safe 500 answer; inside CORS so the
# 500 gets the CORS headers too.
app.add_middleware(RequestContext)
app.add_middleware(
    CORSMiddleware,
    allow_origins=_settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Content-Type", _settings.csrf_header_name, "Idempotency-Key"],
    expose_headers=["Content-Disposition", "Retry-After", "X-Request-ID"],
)
# Outermost of all, so refusals from the layers above get the headers too.
app.add_middleware(SecurityHeaders)


@app.get("/health/live")
def health_live():
    return {"status": "ok"}


@app.get("/api/v1/health")
def api_health():
    return {
        "status": "ok",
        "service": "csc-business-crm-api",
    }


@app.get(
    "/api/v1/health/ready",
    response_model=HealthReadiness,
    responses={503: {"model": HealthReadiness, "description": "The database is down"}},
)
def api_ready(db: DbSession, response: Response) -> HealthReadiness:
    """For load balancers and monitors; needs no sign-in and says only
    whether the database and Redis answer."""
    result = ops_service.readiness(db)
    if result.status is HealthStatus.UNAVAILABLE:
        response.status_code = 503
    return result


@app.exception_handler(ServiceError)
def handle_service_error(_: Request, exc: ServiceError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code, content=exc.body(), headers=exc.headers()
    )


@app.exception_handler(RequestValidationError)
def handle_validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
    # FastAPI's default echoes each rejected value ("input"), which could be an
    # Aadhaar or PAN number from an OCR review; report only where and why.
    errors = [
        {k: v for k, v in error.items() if k not in ("input", "ctx", "url")}
        for error in exc.errors()
    ]
    return JSONResponse(status_code=422, content={"detail": jsonable_encoder(errors)})


@app.exception_handler(DataError)
def handle_data_error(_: Request, exc: DataError) -> JSONResponse:
    # Input PostgreSQL cannot store (e.g. a NUL character) is a client error;
    # the request's session is rolled back by get_db. No details are leaked.
    return JSONResponse(
        status_code=422,
        content={"detail": "The request contains characters that cannot be stored."},
    )


@app.exception_handler(StorageNotConfigured)
def handle_storage_not_configured(
    _: Request, exc: StorageNotConfigured
) -> JSONResponse:
    # Deployment problem, not a client error; details stay in server config.
    return JSONResponse(
        status_code=503, content={"detail": "Document storage is not configured."}
    )


app.include_router(api_router)
