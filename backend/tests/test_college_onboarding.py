"""Comprehensive tests for college onboarding: role-scoped domains, verification policies,
CSV/Excel bulk student provisioning, preview/error reports, individual activation emails,
resend activation, student suspension/restore, security, concurrency, and PG 18.4 RLS.
"""

from __future__ import annotations

import io
import json
import os
import smtplib
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from openpyxl import Workbook, load_workbook
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import get_settings
from app.core.database import Base, get_db, set_rls_context
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import (
    AccountActivation,
    BulkImportBatch,
    BulkImportRow,
    College,
    CollegeDomain,
    StudentProfile,
    User,
)


def _make_xlsx(headers: list[str], rows: list[list[object]]) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.append(headers)
    for r in rows:
        ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


@pytest.fixture()
def onb_env(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("EMAIL_BACKEND", "local_file")
    monkeypatch.setenv("PUBLIC_APP_URL", "http://localhost:8081")
    monkeypatch.setenv("LOCAL_STORAGE_DIR", str(tmp_path / "files"))
    monkeypatch.setenv("MAIL_OUTBOX_DIR", str(tmp_path / "mail"))
    monkeypatch.setenv("QR_SIGNING_SECRET", "test-qr-secret-key-32-bytes-minimum!!")
    monkeypatch.setenv("EMAIL_PAYLOAD_ENCRYPTION_KEY", "D" * 43 + "=")
    get_settings.cache_clear()

    eng = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool, future=True)
    Base.metadata.create_all(eng)
    Local = sessionmaker(bind=eng, future=True)

    def override_db():
        with Local() as s:
            yield s

    app.dependency_overrides[get_db] = override_db
    with Local() as db:
        c1 = College(name="Alpha U", slug="alpha-u", timezone="Asia/Kolkata")
        c2 = College(name="Beta U", slug="beta-u", timezone="Asia/Kolkata")
        db.add_all([c1, c2])
        db.flush()
        db.add_all([
            CollegeDomain(college_id=c1.id, domain="student.alphau.edu.in", allowed_role="student", is_active=True),
            CollegeDomain(college_id=c1.id, domain="faculty.alphau.edu.in", allowed_role="faculty_mgmt", is_active=True),
            CollegeDomain(college_id=c2.id, domain="betau.edu.in", allowed_role="both", is_active=True),
        ])
        pwd = hash_password("Pass#2026")
        admin1 = User(college_id=c1.id, email="admin@faculty.alphau.edu.in", password_hash=pwd, role="faculty_mgmt", status="active", name="Admin A", is_college_admin=True)
        plain_fac = User(college_id=c1.id, email="fac@faculty.alphau.edu.in", password_hash=pwd, role="faculty_mgmt", status="active", name="Plain Fac", is_college_admin=False)
        admin2 = User(college_id=c2.id, email="admin@betau.edu.in", password_hash=pwd, role="faculty_mgmt", status="active", name="Admin B", is_college_admin=True)
        existing_s = User(college_id=c1.id, email="exists@student.alphau.edu.in", password_hash=pwd, role="student", status="active", name="Existing Stu", email_verified_at=datetime.now(UTC))
        founder = User(college_id=None, email="founder@campusline.app", password_hash=pwd, role="founder", status="active", name="Founder")
        db.add_all([admin1, plain_fac, admin2, existing_s, founder])
        db.flush()
        db.add(StudentProfile(user_id=existing_s.id, college_id=c1.id, reg_number="24CS001", batch="2024-2028", grad_year=2028, stream="CSE"))
        db.commit()
        ids = {
            "c1_id": str(c1.id),
            "c2_id": str(c2.id),
            "admin1_id": str(admin1.id),
            "admin2_id": str(admin2.id),
            "existing_s_id": str(existing_s.id),
        }

    client = TestClient(app)

    def login(email: str, password: str = "Pass#2026") -> dict[str, str]:
        r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    try:
        yield client, Local, login, ids, tmp_path
    finally:
        app.dependency_overrides.clear()
        get_settings.cache_clear()


def test_role_scoped_domains_and_policy_defaults(onb_env):
    client, _Local, login, _ids, _tmp = onb_env
    admin1_h = login("admin@faculty.alphau.edu.in")

    # Defaults MUST require ID verification for both self-reg and bulk imports!
    pol = client.get("/api/v1/college-admin/policy", headers=admin1_h).json()
    assert pol["require_id_verification_self_reg"] is True
    assert pol["require_id_verification_bulk"] is True

    # Student cannot use faculty-only domain; faculty cannot use student-only domain.
    r_bad_stu = client.post(
        "/api/v1/auth/register/student",
        json={"name": "Stu Bad", "email": "x@faculty.alphau.edu.in", "password": "Password#123", "reg_number": "24CS900", "batch": "2024-2028", "grad_year": 2028, "stream": "CSE"},
    )
    assert r_bad_stu.status_code == 403
    r_bad_fac = client.post(
        "/api/v1/auth/register/faculty",
        json={"name": "Fac Bad", "email": "y@student.alphau.edu.in", "password": "Password#123", "employee_id": "EMP-900", "kind": "faculty", "department": "CSE", "designation": "Assistant Professor"},
    )
    assert r_bad_fac.status_code == 403

    # Valid student domain succeeds
    r_ok = client.post(
        "/api/v1/auth/register/student",
        json={"name": "Stu Good", "email": "good@student.alphau.edu.in", "password": "Password#123", "reg_number": "24CS901", "batch": "2024-2028", "grad_year": 2028, "stream": "CSE"},
    )
    assert r_ok.status_code == 202, r_ok.text


def test_csv_bulk_import_preview_errors_commit_activation_and_suspension(onb_env):
    client, Local, login, ids, tmp_path = onb_env
    admin1_h = login("admin@faculty.alphau.edu.in")
    fac_h = login("fac@faculty.alphau.edu.in")
    admin2_h = login("admin@betau.edu.in")
    founder_h = login("founder@campusline.app")

    # Configure college policy rules
    assert client.put(
        "/api/v1/college-admin/policy",
        headers=admin1_h,
        json={
            "student_id_prefix": "24",
            "student_reg_regex": r"^24[A-Z]{2}\d{3}$",
            "eligible_grad_year_min": 2025,
            "eligible_grad_year_max": 2030,
            "require_id_verification_self_reg": True,
            "require_id_verification_bulk": True,
        },
    ).status_code == 200

    csv_text = (
        b"email,reg_number,name,batch,grad_year,stream,specialization,class_section\n"
        b"alice@student.alphau.edu.in,24CS101,Alice One,2024-2028,2028,CSE,AI,A\n"
        b"bob@student.alphau.edu.in,24CS102,Bob Two,2024-2028,2028,CSE,DS,B\n"
        b"alice@student.alphau.edu.in,24CS103,Alice Dup,2024-2028,2028,CSE,,\n"
        b"exists@student.alphau.edu.in,24CS104,Existing Email,2024-2028,2028,CSE,,\n"
        b"bad@gmail.com,24CS105,=CMD|Evil,2024-2028,2028,CSE,,\n"
        b"badfac@faculty.alphau.edu.in,24CS106,Wrong Role Dom,2024-2028,2028,CSE,,\n"
        b"badreg@student.alphau.edu.in,99XX,Bad Reg,2024-2028,2028,CSE,,\n"
        b"old@student.alphau.edu.in,24CS107,Old Grad,2024-2028,2021,CSE,,\n"
        b"dupReg@student.alphau.edu.in,24CS001,DB Dup Reg,2024-2028,2028,CSE,,\n"
    )

    # Unauthorized callers blocked (403)
    assert client.post("/api/v1/college-admin/imports/preview", headers=fac_h, files={"file": ("s.csv", csv_text, "text/csv")}).status_code == 403

    # Upload preview
    prev = client.post("/api/v1/college-admin/imports/preview", headers=admin1_h, files={"file": ("students.csv", csv_text, "text/csv")})
    assert prev.status_code == 201, prev.text
    p = prev.json()
    batch_id = p["id"]
    assert p["total_rows"] == 9 and p["valid_rows"] == 2 and p["invalid_rows"] == 7

    # Cross-college admin cannot inspect or commit Alpha U's batch
    assert client.get(f"/api/v1/college-admin/imports/{batch_id}", headers=admin2_h).status_code == 404
    assert client.post(f"/api/v1/college-admin/imports/{batch_id}/commit", headers=admin2_h).status_code == 404

    # Error report download sanitizes CSV formula injection and supports xlsx
    err_csv = client.get(f"/api/v1/college-admin/imports/{batch_id}/errors?format=csv", headers=admin1_h)
    assert err_csv.status_code == 200 and "'=CMD|Evil" in err_csv.text
    err_xlsx = client.get(f"/api/v1/college-admin/imports/{batch_id}/errors?format=xlsx", headers=admin1_h)
    assert err_xlsx.status_code == 200
    wb = load_workbook(io.BytesIO(err_xlsx.content))
    assert wb.active.max_row == 8  # header + 7 invalid rows

    # Commit with simulated SMTP failure on second email -> accounts still exist, second marked email_failed
    call_count = 0
    orig_send = __import__("app.services.email_service", fromlist=["send_email"]).send_email

    def _flaky_send(**kwargs):
        nonlocal call_count
        call_count += 1
        if call_count == 2:
            raise smtplib.SMTPException("smtp down")
        return orig_send(**kwargs)

    with patch("app.api.onboarding.send_email", side_effect=_flaky_send):
        com = client.post(f"/api/v1/college-admin/imports/{batch_id}/commit", headers=admin1_h)
    assert com.status_code == 200, com.text
    cdata = com.json()
    assert cdata["provisioned_rows"] == 2 and cdata["email_failed"] == 1
    # Re-commit rejected (409)
    assert client.post(f"/api/v1/college-admin/imports/{batch_id}/commit", headers=admin1_h).status_code == 409

    # Verify NO shared password hashes & pending_activation blocks login
    with Local() as db:
        alice = db.query(User).filter(User.email == "alice@student.alphau.edu.in").one()
        bob = db.query(User).filter(User.email == "bob@student.alphau.edu.in").one()
        assert alice.status == "pending_activation" and bob.status == "pending_activation"
        assert alice.password_hash != bob.password_hash
        assert alice.password_hash.startswith("$argon2id$")

    # Extract Alice's activation token from outbox
    mail_dir = tmp_path / "mail"
    alice_files = list(mail_dir.glob("*.json"))
    assert len(alice_files) == 1
    alice_mail = json.loads(alice_files[0].read_text(encoding="utf-8"))
    assert "campusline://activate-account?token=" in alice_mail["action_url"]
    alice_token = alice_mail["action_url"].split("token=", 1)[1]

    # Resend activation for Bob -> marks provisioned & delivers new token
    detail = client.get(f"/api/v1/college-admin/imports/{batch_id}", headers=admin1_h).json()
    bob_row = next(r for r in detail["rows"] if r["email"] == "bob@student.alphau.edu.in")
    assert bob_row["status"] == "email_failed"
    before_r1 = set(mail_dir.glob("*.json"))
    assert client.post(f"/api/v1/college-admin/imports/{batch_id}/rows/{bob_row['id']}/resend", headers=admin1_h).status_code == 200
    bob_file_1 = (set(mail_dir.glob("*.json")) - before_r1).pop()
    bob_tok_1 = json.loads(bob_file_1.read_text(encoding="utf-8"))["action_url"].split("token=", 1)[1]
    # Resend again -> invalidates bob_tok_1!
    before_r2 = set(mail_dir.glob("*.json"))
    assert client.post(f"/api/v1/college-admin/imports/{batch_id}/rows/{bob_row['id']}/resend", headers=admin1_h).status_code == 200
    bob_file_2 = (set(mail_dir.glob("*.json")) - before_r2).pop()
    bob_tok_2 = json.loads(bob_file_2.read_text(encoding="utf-8"))["action_url"].split("token=", 1)[1]
    assert bob_tok_1 != bob_tok_2
    assert client.post("/api/v1/auth/activate-account", json={"token": bob_tok_1, "password": "BobPassword#1"}).status_code == 400

    # Alice activates (require_id_verification_bulk=True -> lands in pending_id!)
    act = client.post("/api/v1/auth/activate-account", json={"token": alice_token, "password": "AlicePassword#1"})
    assert act.status_code == 200, act.text
    assert act.json()["user"]["status"] == "pending_id"
    # Reusing Alice's token fails (400)
    assert client.post("/api/v1/auth/activate-account", json={"token": alice_token, "password": "AlicePassword#2"}).status_code == 400
    # Alice can log in with her chosen password, still blocked from active student endpoints until ID check
    alice_h = login("alice@student.alphau.edu.in", "AlicePassword#1")
    assert client.get("/api/v1/clubs", headers=alice_h).status_code == 403

    # College admin toggles require_id_verification_bulk=False -> Bob activates directly to 'active'!
    assert client.put(
        "/api/v1/college-admin/policy",
        headers=admin1_h,
        json={"require_id_verification_self_reg": True, "require_id_verification_bulk": False},
    ).status_code == 200
    bob_act = client.post("/api/v1/auth/activate-account", json={"token": bob_tok_2, "password": "BobPassword#1"})
    assert bob_act.status_code == 200 and bob_act.json()["user"]["status"] == "active"
    bob_h = {"Authorization": f"Bearer {bob_act.json()['access_token']}"}
    assert client.get("/api/v1/clubs", headers=bob_h).status_code == 200

    # College admin suspends Bob -> session revoked immediately; restore brings Bob back
    bob_id = bob_act.json()["user"]["id"]
    assert client.post(f"/api/v1/college-admin/students/{bob_id}/suspend", headers=admin2_h, json={"reason": "Hack"}).status_code == 404
    assert client.post(f"/api/v1/college-admin/students/{bob_id}/suspend", headers=admin1_h, json={"reason": "Conduct hold"}).status_code == 200
    assert client.get("/api/v1/auth/me", headers=bob_h).status_code == 401
    assert client.post("/api/v1/auth/login", json={"email": "bob@student.alphau.edu.in", "password": "BobPassword#1"}).status_code == 403
    rest = client.post(f"/api/v1/college-admin/students/{bob_id}/restore", headers=admin1_h)
    assert rest.status_code == 200

    # Founder kill switch blocks college admin bulk endpoints immediately
    assert client.post(f"/api/v1/founder/colleges/{ids['c1_id']}/verification-suspended", headers=founder_h, json={"suspended": True, "reason": "Audit"}).status_code == 200
    assert client.get("/api/v1/college-admin/imports", headers=admin1_h).status_code == 403


def test_excel_bulk_import_preview_and_expired_activation(onb_env):
    client, Local, login, _ids, tmp_path = onb_env
    admin1_h = login("admin@faculty.alphau.edu.in")

    xlsx_bytes = _make_xlsx(
        ["email", "registration_number", "full_name", "batch", "graduation_year", "department"],
        [
            ["eve@student.alphau.edu.in", "24EC201", "Eve Excel", "2024-2028", 2028, "ECE"],
            ["bad@student.alphau.edu.in", "24EC202", "", "2024-2028", "notyear", "ECE"],
        ],
    )
    prev = client.post(
        "/api/v1/college-admin/imports/preview",
        headers=admin1_h,
        files={"file": ("roster.xlsx", xlsx_bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
    )
    assert prev.status_code == 201, prev.text
    p = prev.json()
    assert p["file_format"] == "xlsx" and p["valid_rows"] == 1 and p["invalid_rows"] == 1
    com = client.post(f"/api/v1/college-admin/imports/{p['id']}/commit", headers=admin1_h)
    assert com.status_code == 200 and com.json()["provisioned_rows"] == 1

    tok = json.loads(max((tmp_path / "mail").glob("*.json")).read_text(encoding="utf-8"))["action_url"].split("token=", 1)[1]
    with Local() as db:
        row = db.query(AccountActivation).filter(AccountActivation.consumed_at.is_(None)).one()
        row.expires_at = datetime.now(UTC) - timedelta(hours=1)
        db.commit()
    assert client.post("/api/v1/auth/activate-account", json={"token": tok, "password": "EvePassword#1"}).status_code == 400


PG_MIG_URL = os.getenv("TEST_STAGE2B_MIGRATION_URL") or os.getenv("TEST_DATABASE_MIGRATION_URL")
PG_APP_URL = os.getenv("TEST_STAGE2B_APP_URL") or os.getenv("TEST_DATABASE_URL")


@pytest.mark.skipif(not (PG_MIG_URL and PG_APP_URL), reason="Isolated PostgreSQL env vars not configured")
def test_college_onboarding_postgres_rls_and_concurrent_commit(monkeypatch, tmp_path):
    monkeypatch.setenv("EMAIL_BACKEND", "local_file")
    monkeypatch.setenv("MAIL_OUTBOX_DIR", str(tmp_path / "mail"))
    get_settings.cache_clear()

    mig_eng = create_engine(PG_MIG_URL, future=True)
    app_eng = create_engine(PG_APP_URL, future=True)
    MigSession = sessionmaker(bind=mig_eng, future=True)
    AppSession = sessionmaker(bind=app_eng, future=True)

    pwd = hash_password("Pass#2026")
    with MigSession() as db:
        c1 = College(name="OB Alpha", slug=f"ob-a-{os.urandom(3).hex()}", timezone="Asia/Kolkata")
        c2 = College(name="OB Beta", slug=f"ob-b-{os.urandom(3).hex()}", timezone="Asia/Kolkata")
        db.add_all([c1, c2])
        db.flush()
        adm1 = User(college_id=c1.id, email=f"adm@{c1.slug}.edu.in", password_hash=pwd, role="faculty_mgmt", status="active", name="Adm 1", is_college_admin=True)
        adm2 = User(college_id=c2.id, email=f"adm@{c2.slug}.edu.in", password_hash=pwd, role="faculty_mgmt", status="active", name="Adm 2", is_college_admin=True)
        db.add_all([adm1, adm2])
        db.flush()
        batch = BulkImportBatch(college_id=c1.id, uploaded_by_user_id=adm1.id, filename="pg.csv", file_format="csv", status="previewed", total_rows=1, valid_rows=1, invalid_rows=0)
        db.add(batch)
        db.flush()
        db.add(BulkImportRow(batch_id=batch.id, college_id=c1.id, row_number=2, email=f"st@{c1.slug}.edu.in", reg_number="24CS777", name="PG Stu", batch="2024-2028", grad_year=2028, stream="CSE", is_valid=True, status="valid"))
        db.commit()
        c1_id, c2_id, adm1_id, adm2_id, batch_id = c1.id, c2.id, adm1.id, adm2.id, batch.id

    try:
        # 1. Cross-college RLS isolation under restricted campusline_app (NOBYPASSRLS)
        with AppSession() as db:
            rol = db.execute(text("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user")).one()
            assert rol == (False, False)
            set_rls_context(db, college_id=c1_id, current_user_id=adm1_id)
            assert db.query(BulkImportBatch).filter(BulkImportBatch.id == batch_id).count() == 1
            assert db.query(BulkImportRow).filter(BulkImportRow.batch_id == batch_id).count() == 1
        with AppSession() as db:
            set_rls_context(db, college_id=c2_id, current_user_id=adm2_id)
            assert db.query(BulkImportBatch).filter(BulkImportBatch.id == batch_id).count() == 0
            assert db.query(BulkImportRow).filter(BulkImportRow.batch_id == batch_id).count() == 0

        # 2. Concurrent commit on the same batch -> strictly ONE succeeds (200) and ONE gets 409!
        from app.api.onboarding import commit_student_import

        def _commit(_):
            with AppSession() as s:
                set_rls_context(s, college_id=c1_id, current_user_id=adm1_id)
                u = s.query(User).filter(User.id == adm1_id).one()
                try:
                    commit_student_import(batch_id, user=u, db=s)
                    return 200
                except HTTPException as exc:
                    s.rollback()
                    return exc.status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            res = sorted(pool.map(_commit, [1, 2]))
        assert res == [200, 409], f"Expected [200, 409], got {res}"

        with AppSession() as db:
            set_rls_context(db, college_id=c1_id, current_user_id=adm1_id)
            assert db.query(AccountActivation).filter(AccountActivation.college_id == c1_id).count() == 1
        with AppSession() as db:
            set_rls_context(db, college_id=c2_id, current_user_id=adm2_id)
            assert db.query(AccountActivation).filter(AccountActivation.college_id == c1_id).count() == 0
    finally:
        with MigSession() as db:
            db.execute(text("DELETE FROM audit_logs WHERE college_id IN (:a, :b)"), {"a": c1_id, "b": c2_id})
            db.execute(text("DELETE FROM account_activations WHERE college_id IN (:a, :b)"), {"a": c1_id, "b": c2_id})
            db.execute(text("DELETE FROM bulk_import_rows WHERE college_id IN (:a, :b)"), {"a": c1_id, "b": c2_id})
            db.execute(text("DELETE FROM bulk_import_batches WHERE college_id IN (:a, :b)"), {"a": c1_id, "b": c2_id})
            db.execute(text("DELETE FROM student_profiles WHERE college_id IN (:a, :b)"), {"a": c1_id, "b": c2_id})
            db.execute(text("DELETE FROM users WHERE college_id IN (:a, :b)"), {"a": c1_id, "b": c2_id})
            db.execute(text("DELETE FROM colleges WHERE id IN (:a, :b)"), {"a": c1_id, "b": c2_id})
            db.commit()
        mig_eng.dispose()
        app_eng.dispose()
