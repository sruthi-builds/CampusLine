"""Automated tests for Stage 1 security & configuration hardening.

Covers:
1. JWT_SECRET production validation vs development fallback.
2. Demo seed accounts gated strictly to local development (blocked in production/staging).
3. Idempotent reruns and collision-safe founder, student reg_number, faculty employee_id,
   and college domain handling.
4. Docker Compose startup order and absence of hardcoded default DB passwords.
"""

from __future__ import annotations

from pathlib import Path

import pytest
import yaml
from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import DEV_JWT_FALLBACK, Settings
from app.core.database import Base
from app.core.security import hash_password
from app.models.stage1 import College, CollegeDomain, FacultyProfile, StudentProfile, User
from app.seed import _upsert_college, seed_database


def _make_memory_session():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(engine)
    return engine, sessionmaker(bind=engine, future=True)


# --- 1. JWT_SECRET validation ---
def test_jwt_secret_allows_dev_fallback_in_development():
    s = Settings(_env_file=None, app_env="development")
    assert s.jwt_secret == DEV_JWT_FALLBACK
    assert s.is_local_dev is True


@pytest.mark.parametrize(
    "bad_secret",
    [
        DEV_JWT_FALLBACK,
        "CHANGE_ME_GENERATE_WITH_OPENSSL_RAND_HEX_32",
        "too-short-secret-value-24",
    ],
)
def test_jwt_secret_rejects_weak_or_fallback_values_in_production(bad_secret: str):
    with pytest.raises(ValidationError, match="JWT_SECRET"):
        Settings(_env_file=None, app_env="production", jwt_secret=bad_secret)


def test_jwt_secret_accepts_strong_secret_in_production():
    strong = "a" * 48
    s = Settings(
        _env_file=None,
        app_env="production",
        jwt_secret=strong,
        file_encryption_key="AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        email_payload_encryption_key="BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=",
        qr_signing_secret="q" * 32,
    )
    assert s.jwt_secret == strong
    assert s.is_local_dev is False


# --- 2. Demo seed accounts gated by environment ---
def test_seed_skips_demo_users_in_production():
    engine, SessionLocal = _make_memory_session()
    try:
        settings = Settings(
            _env_file=None,
            app_env="production",
            jwt_secret="p" * 48,
            file_encryption_key="AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            email_payload_encryption_key="BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=",
            qr_signing_secret="q" * 32,
            founder_neel_password="StrongFounderNeel#2026!",
            founder_sruthi_password="",
            founder_admin_password="CHANGE_ME_ADMIN",
        )
        with SessionLocal() as db:
            result = seed_database(db, settings)
            assert result["demo_users_seeded"] is False
            assert result["founders"]["neel"] == "created"
            assert result["founders"]["sruthi"] == "skipped_unconfigured"
            assert result["founders"]["admin"] == "skipped_unconfigured"

            users = db.query(User).all()
            assert [u.email for u in users] == ["neel@campusline.app"]
            assert db.query(College).count() == 0
    finally:
        engine.dispose()


def test_seed_skips_demo_users_in_staging():
    engine, SessionLocal = _make_memory_session()
    try:
        settings = Settings(
            _env_file=None,
            app_env="staging",
            jwt_secret="s" * 48,
            file_encryption_key="a" * 44,
            email_payload_encryption_key="b" * 44,
            qr_signing_secret="q" * 40,
        )
        with SessionLocal() as db:
            result = seed_database(db, settings)
            assert result["demo_users_seeded"] is False
            assert db.query(User).count() == 0
    finally:
        engine.dispose()


def test_seed_creates_demo_users_in_development_and_is_idempotent():
    engine, SessionLocal = _make_memory_session()
    try:
        settings = Settings(
            _env_file=None,
            app_env="development",
            founder_neel_password="DevFounderNeel#2026!",
        )
        with SessionLocal() as db:
            first = seed_database(db, settings)
            assert first["demo_users_seeded"] is True
            assert first["founders"]["neel"] == "created"
            assert first["demo_results"] == {
                "arjun": "created",
                "kavya": "created",
                "rohan": "created",
            }
            user_count = db.query(User).count()
            college_count = db.query(College).count()
            domain_count = db.query(CollegeDomain).count()

            second = seed_database(db, settings)
            assert second["founders"]["neel"] == "updated"
            assert second["demo_results"] == {
                "arjun": "exists_email",
                "kavya": "exists_email",
                "rohan": "exists_email",
            }
            assert db.query(User).count() == user_count
            assert db.query(College).count() == college_count
            assert db.query(CollegeDomain).count() == domain_count
    finally:
        engine.dispose()


# --- 3. Collision safety ---
def test_seed_refuses_to_promote_non_founder_with_founder_email():
    engine, SessionLocal = _make_memory_session()
    try:
        with SessionLocal() as db:
            c = College(name="SNUC", slug="snuc", timezone="Asia/Kolkata")
            db.add(c)
            db.flush()
            existing = User(
                college_id=c.id,
                email="neel@campusline.app",
                password_hash=hash_password("StudentPass#123"),
                role="student",
                status="active",
                name="Existing Student",
            )
            db.add(existing)
            db.commit()

            settings = Settings(
                _env_file=None,
                app_env="development",
                founder_neel_password="AttemptedOverwrite#2026!",
            )
            with pytest.raises(RuntimeError, match="Refusing to overwrite non-founder"):
                seed_database(db, settings)
            db.rollback()

            check = db.query(User).filter(User.email == "neel@campusline.app").first()
            assert check is not None
            assert check.role == "student"
            assert check.name == "Existing Student"
    finally:
        engine.dispose()


def test_seed_skips_student_reg_number_and_faculty_employee_id_collisions():
    engine, SessionLocal = _make_memory_session()
    try:
        with SessionLocal() as db:
            snuc = College(name="Shiv Nadar University Chennai", slug="snuc", timezone="Asia/Kolkata")
            db.add(snuc)
            db.flush()

            real_student = User(
                college_id=snuc.id,
                email="real.student@snuchennai.edu.in",
                password_hash=hash_password("RealPass#123"),
                role="student",
                status="active",
                name="Real Student",
            )
            real_faculty = User(
                college_id=snuc.id,
                email="real.faculty@snuchennai.edu.in",
                password_hash=hash_password("RealPass#123"),
                role="faculty",
                status="active",
                name="Real Faculty",
            )
            db.add_all([real_student, real_faculty])
            db.flush()
            db.add(
                StudentProfile(
                    user_id=real_student.id,
                    college_id=snuc.id,
                    reg_number="SNUC24IOT042",
                    batch="2024-2028",
                    grad_year=2028,
                    stream="IoT",
                )
            )
            db.add(
                FacultyProfile(
                    user_id=real_faculty.id,
                    college_id=snuc.id,
                    employee_id="EMP-CSE-108",
                    kind="faculty",
                    department="CSE",
                    designation="Professor",
                )
            )
            db.commit()

            settings = Settings(_env_file=None, app_env="development")
            res = seed_database(db, settings)
            assert res["demo_results"]["arjun"] == "skipped_id_collision"
            assert res["demo_results"]["kavya"] == "skipped_id_collision"
            assert res["demo_results"]["rohan"] == "created"

            # Verify unrelated existing users were untouched.
            assert db.query(User).filter(User.email == "arjun.iot@snuchennai.edu.in").first() is None
            assert db.query(User).filter(User.email == "kavya.fac@snuchennai.edu.in").first() is None
            assert db.query(User).filter(User.email == "real.student@snuchennai.edu.in").first().name == "Real Student"
            assert db.query(User).filter(User.email == "real.faculty@snuchennai.edu.in").first().name == "Real Faculty"
    finally:
        engine.dispose()


def test_upsert_college_does_not_reassign_existing_domain():
    engine, SessionLocal = _make_memory_session()
    try:
        with SessionLocal() as db:
            c1 = College(name="First College", slug="first", timezone="Asia/Kolkata")
            db.add(c1)
            db.flush()
            db.add(CollegeDomain(college_id=c1.id, domain="shared.edu.in", is_active=True))
            db.commit()

            _upsert_college(
                db,
                name="Second College",
                slug="second",
                domain="shared.edu.in",
                city="Chennai",
                tz="Asia/Kolkata",
            )
            db.commit()

            dom = db.query(CollegeDomain).filter(CollegeDomain.domain == "shared.edu.in").first()
            assert dom is not None
            assert dom.college_id == c1.id
    finally:
        engine.dispose()


# --- 4. Docker Compose startup safety & secret safety ---
def test_docker_compose_runs_safe_pg18_single_worker_without_auto_seed():
    compose_path = Path(__file__).resolve().parents[2] / "docker-compose.yml"
    raw = compose_path.read_text(encoding="utf-8")
    assert "campusline_dev_only" not in raw
    assert "campusline_app_dev" not in raw

    data = yaml.safe_load(raw)
    postgres = data["services"]["postgres"]
    assert postgres["image"] == "postgres:18-alpine"
    assert postgres["environment"]["PGDATA"] == "/var/lib/postgresql/data"
    assert "pgdata18" in data["volumes"]

    api = data["services"]["api"]
    api_cmd = " ".join(api["command"]) if isinstance(api["command"], list) else str(api["command"])
    assert "uvicorn" in api_cmd
    assert "--workers 1" in api_cmd
    assert "app.seed" not in api_cmd
    assert "alembic upgrade head" not in api_cmd
    assert api["depends_on"]["postgres"]["condition"] == "service_healthy"
    assert "./backend/storage/encrypted_files:/app/storage/encrypted_files" in api["volumes"]

    worker = data["services"]["worker"]
    assert worker["depends_on"]["postgres"]["condition"] == "service_healthy"
    assert worker["depends_on"]["api"]["condition"] == "service_healthy"
    assert "DATABASE_MIGRATION_URL" not in worker["environment"]
