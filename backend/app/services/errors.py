class ServiceError(Exception):
    """Business-rule failure with a safe, client-facing message."""

    status_code = 400

    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail

    def body(self) -> dict:
        """The JSON response body; subclasses may add fields."""
        return {"detail": self.detail}

    def headers(self) -> dict[str, str] | None:
        """Extra response headers; subclasses may add some."""
        return None


class NotFoundError(ServiceError):
    status_code = 404


class BusinessRuleError(ServiceError):
    status_code = 422


class ConflictError(ServiceError):
    status_code = 409


class AuthenticationError(ServiceError):
    status_code = 401


class PermissionDeniedError(ServiceError):
    status_code = 403


class TooManyAttemptsError(ServiceError):
    """Too many failed sign-ins; the client may try again after
    ``retry_after`` seconds (sent as the Retry-After header)."""

    status_code = 429

    def __init__(self, detail: str, retry_after: int) -> None:
        super().__init__(detail)
        self.retry_after = max(1, retry_after)

    def headers(self) -> dict[str, str]:
        return {"Retry-After": str(self.retry_after)}
