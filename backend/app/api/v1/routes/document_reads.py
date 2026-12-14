from typing import Annotated

from fastapi import APIRouter, File, Form, Path, UploadFile, status
from fastapi.concurrency import run_in_threadpool

from app.api.v1.routes.documents import UPLOAD, _read_limited
from app.core.dependencies import AUTH_RESPONSES, CurrentUser, DbSession
from app.schemas.document_read import (
    DocumentReadCreated,
    DocumentReadResult,
    DocumentReadType,
)
from app.schemas.error import ErrorResponse
from app.schemas.job import MAX_DB_INT
from app.services import document_read_service as svc
from app.services.file_validation import check_upload

# Any signed-in user may read a document for a new customer or vehicle;
# only the uploader (or an admin) sees or uses the reading.
router = APIRouter(
    prefix="/document-reads", tags=["document reads"], responses=AUTH_RESPONSES
)

ReadId = Annotated[int, Path(gt=0, le=MAX_DB_INT)]


@router.post(
    "",
    response_model=DocumentReadCreated,
    status_code=status.HTTP_202_ACCEPTED,
    responses=UPLOAD,
)
async def upload_document_read(
    user: CurrentUser,
    db: DbSession,
    file: Annotated[UploadFile, File(description="PDF, PNG or JPEG, up to 10 MB")],
    document_type: Annotated[DocumentReadType, Form()] = DocumentReadType.AUTO,
) -> DocumentReadCreated:
    """Read a document before its customer or vehicle exists, to fill a
    form. Poll GET /document-reads/{id}.

    Customer form: any document (``auto``, the default, recognises Aadhaar,
    PAN and driving licence and reads anything else with the generic
    reader; ``aadhaar``/``pan`` read that card as before). Pass the id as
    ``document_read_id`` when creating the customer.

    Add-vehicle form: ``vehicle`` recognises an RC, insurance, PUC, permit,
    fitness certificate, tax receipt or vehicle status screenshot (or name
    the kind). Pass the id as ``document_read_id`` to POST /vehicles.

    Unused reads are deleted after 24 hours."""
    data = await _read_limited(file)
    checked = await run_in_threadpool(check_upload, data, file.filename)
    return await run_in_threadpool(svc.upload, db, checked, document_type, user)


@router.get(
    "/{read_id}",
    response_model=DocumentReadResult,
    responses={404: {"model": ErrorResponse, "description": "Not found"}},
)
def get_document_read(
    read_id: ReadId, user: CurrentUser, db: DbSession
) -> DocumentReadResult:
    return svc.get_read(db, read_id, user)
