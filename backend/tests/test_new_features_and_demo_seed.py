"""Tests for newly added API endpoints and idempotent dev-only demo seeding."""

from __future__ import annotations

import io
import zipfile
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import Settings
from app.core.database import Base, get_db
from app.core.security import hash_password
from app.demo_seed import _assert_safe_dev_target, run_demo_seed
from app.main import app
from app.models.stage1 import College, CollegeDomain, StudentProfile, User
from app.models.stage2 import Club, ClubRole


@pytest.fixture()
def feat_env(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("LOCAL_STORAGE_DIR", str(tmp_path / "files"))
    monkeypatch.setenv("MAIL_OUTBOX_DIR", str(tmp_path / "mail"))
    monkeypatch.setenv("QR_SIGNING_SECRET", "test-qr-secret-key-32-bytes-minimum!!")
    monkeypatch.setenv("RAZORPAY_KEY_SECRET", "test-rzp-key-secret-32-bytes-min!!")
    monkeypatch.setenv("RAZORPAY_WEBHOOK_SECRET", "test-rzp-wh-secret-32-bytes-min!!")

    from app.core.config import get_settings

    get_settings.cache_clear()
    eng = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(eng)
    Local = sessionmaker(bind=eng, future=True)

    def override_db():
        with Local() as s:
            yield s

    app.dependency_overrides[get_db] = override_db
    with Local() as db:
        c = College(name="Test College", slug="testc", timezone="Asia/Kolkata")
        db.add(c)
        db.flush()
        db.add(CollegeDomain(college_id=c.id, domain="testc.edu.in", is_active=True))
        pwd = hash_password("TestPass#2026")
        fac = User(college_id=c.id, email="fac@testc.edu.in", password_hash=pwd, role="college_admin", status="active", name="Dr. Fac")
        coord = User(college_id=c.id, email="coord@testc.edu.in", password_hash=pwd, role="faculty", status="active", name="Prof. Coord")
        s1 = User(college_id=c.id, email="s1@testc.edu.in", password_hash=pwd, role="student", status="active", name="Student One")
        s2 = User(college_id=c.id, email="s2@testc.edu.in", password_hash=pwd, role="student", status="active", name="Student Two")
        founder = User(college_id=None, email="founder@campusline.app", password_hash=pwd, role="founder", status="active", name="Founder")
        db.add_all([fac, coord, s1, s2, founder])
        db.flush()
        db.add(StudentProfile(user_id=s1.id, college_id=c.id, reg_number="T001", batch="2024-2028", grad_year=2028, stream="CSE"))
        db.add(StudentProfile(user_id=s2.id, college_id=c.id, reg_number="T002", batch="2024-2028", grad_year=2028, stream="CSE"))
        club = Club(college_id=c.id, name="Test Club", slug="test-club", category="Tech", created_by_user_id=fac.id)
        db.add(club)
        db.flush()
        db.add(ClubRole(college_id=c.id, club_id=club.id, user_id=fac.id, role="faculty_coordinator", permissions_json={}))
        db.add(ClubRole(college_id=c.id, club_id=club.id, user_id=coord.id, role="faculty_coordinator", permissions_json={}))
        db.commit()
        ids = {"college_id": str(c.id), "club_id": str(club.id), "fac_id": str(fac.id), "s1_id": str(s1.id), "s2_id": str(s2.id)}

    client = TestClient(app)

    def login(email: str) -> dict[str, str]:
        r = client.post("/api/v1/auth/login", json={"email": email, "password": "TestPass#2026"})
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    try:
        yield client, Local, login, ids
    finally:
        app.dependency_overrides.clear()
        get_settings.cache_clear()


def test_new_endpoints_wallet_reports_xlsx_drafts_calendar_and_blocks(feat_env):
    client, _Local, login, ids = feat_env
    fac_h = login("fac@testc.edu.in")
    s1_h = login("s1@testc.edu.in")
    s2_h = login("s2@testc.edu.in")
    founder_h = login("founder@campusline.app")

    now = datetime.now(UTC)
    # 1. Draft event hidden from students, visible to coordinator with include_drafts=true
    draft = client.post(
        "/api/v1/events",
        headers=fac_h,
        json={
            "club_id": ids["club_id"],
            "title": "Hidden Draft",
            "venue": "Lab 1",
            "start_at": (now + timedelta(days=2)).isoformat(),
            "end_at": (now + timedelta(days=2, hours=2)).isoformat(),
            "capacity": 20,
            "price_paise": 0,
            "is_published": False,
        },
    )
    assert draft.status_code == 201, draft.text
    assert len(client.get("/api/v1/events?include_drafts=true", headers=s1_h).json()) == 0
    assert len(client.get("/api/v1/events?include_drafts=true", headers=fac_h).json()) == 1

    # 2. Published paid + team event -> wallet transactions, xlsx export, team leave
    ev_resp = client.post(
        "/api/v1/events",
        headers=fac_h,
        json={
            "club_id": ids["club_id"],
            "title": "Paid Team Sprint",
            "venue": "Hall A",
            "start_at": (now + timedelta(days=4)).isoformat(),
            "end_at": (now + timedelta(days=4, hours=3)).isoformat(),
            "capacity": 10,
            "price_paise": 10000,
            "is_team_event": True,
            "team_min_size": 1,
            "team_max_size": 3,
            "od_eligible": True,
            "is_published": True,
        },
    )
    assert ev_resp.status_code == 201
    ev_id = ev_resp.json()["id"]

    # Bookmark + calendar?scope=bookmarked
    assert client.post(f"/api/v1/events/{ev_id}/bookmark", headers=s1_h).status_code == 200
    bm_cal = client.get("/api/v1/calendar?scope=bookmarked", headers=s1_h).json()
    assert len(bm_cal) == 1 and bm_cal[0]["id"] == ev_id

    # Team create, join, leave (unpaid allowed)
    t_resp = client.post(f"/api/v1/events/{ev_id}/teams", headers=s1_h, json={"name": "Alpha Squad"})
    assert t_resp.status_code == 201
    team_id = t_resp.json()["id"]
    invite_code = t_resp.json()["invite_code"]
    assert client.post(f"/api/v1/events/{ev_id}/teams/join", headers=s2_h, json={"invite_code": invite_code}).status_code == 200
    assert client.delete(f"/api/v1/events/{ev_id}/teams/{team_id}/leave", headers=s2_h).status_code == 200

    # Register & verify wallet transaction ledger + cancelled ticket state
    reg = client.post(f"/api/v1/events/{ev_id}/register", headers=s1_h, json={}).json()
    txs = client.get("/api/v1/wallet/transactions", headers=s1_h).json()
    assert len(txs) == 1 and txs[0]["provider_order_id"] == reg["payment_order"]["provider_order_id"]

    # Export XLSX (verify valid ZIP/OOXML structure)
    xlsx_resp = client.get(f"/api/v1/events/{ev_id}/registrations/export.xlsx", headers=fac_h)
    assert xlsx_resp.status_code == 200
    assert "spreadsheetml.sheet" in xlsx_resp.headers["content-type"]
    with zipfile.ZipFile(io.BytesIO(xlsx_resp.content)) as zf:
        assert "xl/worksheets/sheet1.xml" in zf.namelist()
        sheet_xml = zf.read("xl/worksheets/sheet1.xml").decode("utf-8")
        assert "Student One" in sheet_xml

    # Close attendance session (college_admin AND unassigned faculty coordinator blocked; explicit scanner allowed)
    coord_h = login("coord@testc.edu.in")
    assert client.post(f"/api/v1/events/{ev_id}/attendance/sessions", headers=fac_h, json={"name": "Admin Blocked"}).status_code == 403
    assert client.post(f"/api/v1/events/{ev_id}/attendance/sessions", headers=coord_h, json={"name": "Default Blocked"}).status_code == 403
    coord_uid = client.get("/api/v1/auth/me", headers=coord_h).json()["id"]
    assert client.post(f"/api/v1/events/{ev_id}/scanners", headers=coord_h, json={"user_id": coord_uid}).status_code == 201
    sess_resp = client.post(f"/api/v1/events/{ev_id}/attendance/sessions", headers=coord_h, json={"name": "Gate 1"})
    assert sess_resp.status_code == 201, sess_resp.text
    sess = sess_resp.json()
    assert client.patch(f"/api/v1/events/{ev_id}/attendance/sessions/{sess['id']}/close", headers=fac_h).status_code == 403
    closed = client.patch(f"/api/v1/events/{ev_id}/attendance/sessions/{sess['id']}/close", headers=coord_h)
    assert closed.status_code == 200 and closed.json()["is_open"] is False

    # 3. Forum members, invites, message report snapshot & blocks list
    forum = client.post("/api/v1/forums", headers=fac_h, json={"club_id": ids["club_id"], "name": "Dev Forum", "visibility": "public"}).json()
    fid = forum["id"]
    client.post(f"/api/v1/forums/{fid}/invites", headers=fac_h, json={"ttl_hours": 12})
    assert len(client.get(f"/api/v1/forums/{fid}/invites", headers=fac_h).json()) == 1
    assert len(client.get(f"/api/v1/forums/{fid}/members", headers=fac_h).json()) >= 1
    client.post(f"/api/v1/forums/{fid}/join", headers=s1_h)
    client.post(f"/api/v1/forums/{fid}/join", headers=s2_h)
    msg = client.post(f"/api/v1/forums/{fid}/messages", headers=s2_h, json={"body": "suspicious test text"}).json()
    rep = client.post("/api/v1/reports/message", headers=s1_h, json={"message_id": msg["id"], "reason": "Spam check"})
    assert rep.status_code == 201, rep.text
    f_reports = client.get("/api/v1/founder/reports?status_filter=all", headers=founder_h).json()
    assert any((r.get("reported_message_snapshot") or {}).get("body") == "suspicious test text" for r in f_reports)

    client.post(f"/api/v1/social/blocks/{ids['s2_id']}", headers=s1_h)
    blocks = client.get("/api/v1/social/blocks", headers=s1_h).json()
    assert len(blocks) == 1 and blocks[0]["blocked_user_id"] == ids["s2_id"]

    # 4. Teammate post close
    post = client.post("/api/v1/teammates", headers=s1_h, json={"title": "Need coder", "looking_for": "FastAPI"}).json()
    assert client.patch(f"/api/v1/teammates/{post['id']}/close", headers=s1_h).json()["is_open"] is False

    # 5. Fest pass seats remaining
    fest = client.post(
        "/api/v1/fests",
        headers=fac_h,
        json={"name": "Mini Fest", "start_at": (now + timedelta(days=5)).isoformat(), "end_at": (now + timedelta(days=6)).isoformat(), "pass_capacity": 5},
    ).json()
    client.post(f"/api/v1/fests/passes/{fest['pass_id']}/purchase", headers=s1_h, json={})
    fests = client.get("/api/v1/fests", headers=s1_h).json()
    assert fests[0]["passes"][0]["sold_count"] == 1
    assert fests[0]["passes"][0]["seats_remaining"] == 4


def test_demo_seed_idempotent_and_safety_guards(monkeypatch):
    eng = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool, future=True)
    Base.metadata.create_all(eng)
    Local = sessionmaker(bind=eng, future=True)

    with Local() as db:
        first = run_demo_seed(db, "all")
        second = run_demo_seed(db, "all")

    assert first["clubs"]["created"] == 6
    assert first["events"]["created"] == 9
    assert first["fests"]["created"] == 2
    assert first["forums"]["created"] == 5
    # Second run creates ZERO new rows across every bucket!
    for bucket, counts in second.items():
        assert counts["created"] == 0, f"Duplicate created on 2nd run for {bucket}: {counts}"

    # Safety guards block production & lifelens
    prod_settings = Settings(
        _env_file=None,
        app_env="production",
        jwt_secret="x" * 40,
        file_encryption_key="AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        email_payload_encryption_key="BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=",
        qr_signing_secret="q" * 32,
    )
    with pytest.raises(RuntimeError, match="development|test|Development"):
        _assert_safe_dev_target(prod_settings, "postgresql+psycopg://u:p@127.0.0.1:5432/campusline")

    dev_settings = Settings(app_env="development")
    with pytest.raises(RuntimeError, match="lifelens"):
        _assert_safe_dev_target(dev_settings, "postgresql+psycopg://u:p@127.0.0.1:5432/lifelens")
