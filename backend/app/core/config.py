from functools import lru_cache
from urllib.parse import urlsplit

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

APP_ENVS = ("development", "test", "production")


class Settings(BaseSettings):
    """Settings read from environment variables.

    COOKIE_SECURE defaults to true (cookies only over HTTPS). For local HTTP
    development set COOKIE_SECURE=false.
    """

    model_config = SettingsConfigDict(extra="ignore")

    # APP_ENV=production turns on the start-up safety checks
    # (app/core/startup_checks.py) and hides the interactive API docs.
    app_env: str = "development"
    # Log lines as JSON (one object per line) or readable text (LOG_FORMAT);
    # empty means JSON in production and text elsewhere. LOG_LEVEL as usual.
    log_format: str = ""
    log_level: str = "INFO"
    # Browser origins allowed to call the API with cookies, comma-separated
    # (CORS_ORIGINS). Leave empty when the website and API share one domain.
    cors_origins: str = "http://localhost:5173"
    # Sign-in lockout (Phase 6.7): failures counted over the window.
    login_window_minutes: int = Field(15, ge=1, le=1440)
    login_max_failures_per_email_address: int = Field(5, ge=3, le=100)
    login_max_failures_per_email: int = Field(20, ge=5, le=1000)
    login_max_failures_per_ip: int = Field(100, ge=5, le=10000)
    session_ttl_hours: int = 12
    cookie_secure: bool = True
    session_cookie_name: str = "csc_session"
    csrf_cookie_name: str = "csc_csrf"
    csrf_header_name: str = "X-CSRF-Token"

    # The name in WhatsApp messages to customers (CENTRE_NAME).
    centre_name: str = "Common Service Centre"
    # The only thing printed above a receipt's details (owner request,
    # 25 Dec 2026).
    receipt_heading: str = "TS COMPUTERS"
    # Optional TTF font for receipts (RECEIPT_FONT_PATH), for names in
    # characters the built-in font cannot print.
    receipt_font_path: str = ""

    # Retention (Phase 5.3), in days, for working data the daily clean-up
    # removes. Audit logs, documents, payments and receipts are never
    # removed by it. At least 7 days, so a typo cannot wipe recent data.
    retention_succeeded_tasks_days: int = Field(30, ge=7, le=3650)
    retention_failed_tasks_days: int = Field(90, ge=7, le=3650)
    retention_read_notifications_days: int = Field(90, ge=7, le=3650)
    retention_ended_sessions_days: int = Field(30, ge=7, le=3650)

    # e-Challan check (View challan on a vehicle). CHALLAN_PROVIDER=fake
    # (default: canned answers, no internet) or echallan (the government
    # site, opened in a headless browser by the background worker; the
    # worker image needs Chromium). CHALLAN_MAX_OPEN: checks open at once.
    challan_provider: str = "fake"
    challan_entry_url: str = (
        "https://echallan.parivahan.nic.in/challan/challan-services"
    )
    challan_max_open: int = Field(3, ge=1, le=10)
    # Hosts the check's browser may reach (and their subdomains),
    # comma-separated (CHALLAN_ALLOWED_HOSTS). Private addresses never.
    challan_allowed_hosts: str = "parivahan.nic.in,parivahan.gov.in"

    # Electricity bills (27 Dec 2026). ELECTRICITY_PROVIDER=goa (the payment
    # site, opened by the background worker) or fake (invented bills, no
    # internet); empty means goa in production and fake elsewhere.
    electricity_provider: str = ""

    @property
    def effective_electricity_provider(self) -> str:
        return self.electricity_provider or ("goa" if self.is_production else "fake")

    @field_validator("electricity_provider")
    @classmethod
    def known_electricity_provider(cls, value: str) -> str:
        cleaned = value.strip().lower()
        if cleaned not in ("", "fake", "goa"):
            raise ValueError("ELECTRICITY_PROVIDER must be fake or goa.")
        return cleaned

    @property
    def challan_allowed_host_list(self) -> list[str]:
        return [
            h.strip().lower().strip(".")
            for h in self.challan_allowed_hosts.split(",")
            if h.strip()
        ]

    @model_validator(mode="after")
    def safe_challan_entry_url(self) -> "Settings":
        parts = urlsplit(self.challan_entry_url.strip())
        host = (parts.hostname or "").lower()
        if self.app_env == "production":
            allowed = self.challan_allowed_host_list
            if parts.scheme != "https" or not any(
                host == h or host.endswith("." + h) for h in allowed
            ):
                raise ValueError(
                    "CHALLAN_ENTRY_URL must be an https address on one of "
                    "CHALLAN_ALLOWED_HOSTS in production."
                )
        elif parts.scheme not in ("https", "http", "file"):
            raise ValueError("CHALLAN_ENTRY_URL must be an http(s) address.")
        return self

    @field_validator("challan_provider")
    @classmethod
    def known_challan_provider(cls, value: str) -> str:
        cleaned = value.strip().lower()
        if cleaned not in ("fake", "echallan"):
            raise ValueError("CHALLAN_PROVIDER must be fake or echallan.")
        return cleaned

    @field_validator("app_env")
    @classmethod
    def known_app_env(cls, value: str) -> str:
        # A typo such as "prod" must not quietly skip the production checks.
        cleaned = value.strip().lower()
        if cleaned not in APP_ENVS:
            raise ValueError(f"APP_ENV must be one of: {', '.join(APP_ENVS)}.")
        return cleaned

    @property
    def is_production(self) -> bool:
        return self.app_env.strip().lower() == "production"

    @field_validator("log_format")
    @classmethod
    def known_log_format(cls, value: str) -> str:
        cleaned = value.strip().lower()
        if cleaned not in ("", "json", "text"):
            raise ValueError("LOG_FORMAT must be json or text.")
        return cleaned

    @field_validator("log_level")
    @classmethod
    def known_log_level(cls, value: str) -> str:
        cleaned = value.strip().upper()
        if cleaned not in ("DEBUG", "INFO", "WARNING", "ERROR"):
            raise ValueError("LOG_LEVEL must be DEBUG, INFO, WARNING or ERROR.")
        return cleaned

    @property
    def effective_log_format(self) -> str:
        return self.log_format or ("json" if self.is_production else "text")

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
