"""Application configuration loaded exclusively from environment variables."""

from functools import lru_cache
from pathlib import Path

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEV_JWT_FALLBACK = "dev-only-change-this-secret-key-32b"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = "development"
    app_name: str = "CampusLine"
    debug: bool = False
    public_app_url: str = "http://localhost:8081"
    api_prefix: str = "/api/v1"
    cors_origins: str = "http://localhost:8081,http://localhost:19006,http://localhost:3000"

    # Database URLs (environment-based so local PG 18.4, Docker PG 16, or hosted PG work identically)
    database_url: str = "postgresql+psycopg://campusline_app:campusline_app_dev@127.0.0.1:5432/campusline"
    database_migration_url: str = "postgresql+psycopg://postgres:postgres@127.0.0.1:5432/campusline"
    app_db_role_password: str = ""

    # JWT / Sessions
    jwt_secret: str = Field(min_length=16, default=DEV_JWT_FALLBACK)
    jwt_algorithm: str = "HS256"
    access_token_minutes: int = 30
    refresh_token_days: int = 30

    # Authenticated encryption keys (base64-encoded 32-byte keys)
    file_encryption_key: str = ""
    email_payload_encryption_key: str = ""
    local_storage_dir: str = "./storage/encrypted_files"

    # Email settings
    email_backend: str = "local_file"  # local_file | smtp | gmail_api | resend
    mail_outbox_dir: str = "./storage/mail_outbox"
    email_from: str = "no-reply@campusline.app"
    resend_api_key: str = ""
    gmail_client_id: str = ""
    gmail_client_secret: str = ""
    gmail_refresh_token: str = ""
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_use_tls: bool = True

    email_verify_ttl_minutes: int = 60
    password_reset_ttl_minutes: int = 30
    account_activation_ttl_hours: int = 72

    # Seeded founder accounts (never registerable through public API)
    founder_neel_email: str = "neel@campusline.app"
    founder_neel_password: str = ""
    founder_sruthi_email: str = "sruthi@campusline.app"
    founder_sruthi_password: str = ""
    founder_admin_email: str = "admin@campusline.app"
    founder_admin_password: str = ""

    # Conservative ID verification thresholds
    id_blur_min_variance: float = 90.0
    id_glare_max_ratio: float = 0.14
    id_min_width: int = 400
    id_min_height: int = 250
    # Security default: ML scores NEVER auto-guarantee authenticity without founder review.
    id_auto_approve_enabled: bool = False

    # Graduation worker
    graduation_cutoff_month: int = 6
    graduation_cutoff_day: int = 30
    worker_poll_seconds: int = 60

    # Stage 3: QR ticket signing & Razorpay payments (test | live)
    qr_signing_secret: str = ""
    razorpay_mode: str = "test"
    razorpay_key_id: str = ""
    razorpay_key_secret: str = ""
    razorpay_webhook_secret: str = ""
    payment_hold_minutes: int = 10
    waitlist_offer_minutes: int = 30

    # Stage 5: Optional production infrastructure
    storage_backend: str = "local"  # local | s3
    s3_bucket: str = ""
    s3_region: str = ""
    s3_endpoint_url: str = ""
    s3_access_key_id: str = ""
    s3_secret_access_key: str = ""
    redis_url: str = ""
    expo_push_access_token: str = ""
    auth_rate_limit_per_min: int = 20

    @property
    def is_local_dev(self) -> bool:
        return self.app_env.strip().lower() in {"development", "dev", "local", "test"}

    @property
    def is_strict_env(self) -> bool:
        """True for production, staging, and any non-local environment."""
        return not self.is_local_dev

    @model_validator(mode="after")
    def validate_production_secrets(self) -> "Settings":
        rzp_mode = self.razorpay_mode.strip().lower() or "test"
        if rzp_mode not in {"test", "live"}:
            raise ValueError("RAZORPAY_MODE must be either 'test' or 'live'.")
        email_backend = self.email_backend.strip().lower() or "local_file"
        if email_backend not in {"local_file", "smtp", "gmail_api", "resend"}:
            raise ValueError("EMAIL_BACKEND must be 'local_file', 'smtp', 'gmail_api', or 'resend'.")
        key_id = self.razorpay_key_id.strip()
        has_id = bool(key_id and not key_id.startswith("CHANGE_ME"))
        if has_id:
            if rzp_mode == "test" and not key_id.startswith("rzp_test_"):
                raise ValueError("RAZORPAY_MODE=test requires a test key ID starting with 'rzp_test_'.")
            if rzp_mode == "live" and not key_id.startswith("rzp_live_"):
                raise ValueError("RAZORPAY_MODE=live requires a live key ID starting with 'rzp_live_'.")
        if self.is_local_dev and (rzp_mode == "live" or key_id.startswith("rzp_live_")):
            raise ValueError(
                "Live Razorpay keys (rzp_live_*) are not allowed when APP_ENV is a local/dev/test environment. "
                "Use rzp_test_* keys instead."
            )
        if self.is_strict_env:
            env_label = self.app_env.strip().lower() or "non-local"
            secret = self.jwt_secret.strip()
            if (
                not secret
                or secret == DEV_JWT_FALLBACK
                or secret.startswith("CHANGE_ME")
                or len(secret) < 32
            ):
                raise ValueError(
                    "JWT_SECRET must be explicitly set to a strong secret (at least 32 characters) "
                    f"and cannot use the development fallback when APP_ENV={env_label}."
                )
            for key_name, val in (
                ("FILE_ENCRYPTION_KEY", self.file_encryption_key),
                ("EMAIL_PAYLOAD_ENCRYPTION_KEY", self.email_payload_encryption_key),
                ("QR_SIGNING_SECRET", self.qr_signing_secret),
            ):
                if not val.strip() or val.strip().startswith("CHANGE_ME"):
                    raise ValueError(f"{key_name} must be explicitly configured when APP_ENV={env_label}.")
            if self.storage_backend.strip().lower() == "s3" and (
                not self.s3_bucket.strip() or self.s3_bucket.strip().startswith("CHANGE_ME")
            ):
                raise ValueError(
                    f"S3_BUCKET must be explicitly configured when STORAGE_BACKEND=s3 and APP_ENV={env_label}."
                )
        return self

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def storage_path(self) -> Path:
        p = Path(self.local_storage_dir)
        p.mkdir(parents=True, exist_ok=True)
        return p

    @property
    def mail_outbox_path(self) -> Path:
        p = Path(self.mail_outbox_dir)
        p.mkdir(parents=True, exist_ok=True)
        return p


@lru_cache
def get_settings() -> Settings:
    return Settings()
