"""Tests for Feature 1 (Designated Club Heads & Auto-Invite Lifecycle) & Feature 2 (Club Head Student Identity QR)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import get_settings
from app.core.database import Base, get_db
from app.core.rate_limit import clear_rate_limits
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import (
    College,
    CollegeDomain,
    IDFileAccessLog,
    IDVerification,
    Notification,
    StudentProfile,
    User,
)
from app.models.stage2 import ClubRoleInvitation
from app.models.stage3 import AttendanceRecord
from app.services.file_storage import store_encrypted_file


@pytest.fixture()
def env(monkeypatch, tmp_path):
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("JWT_SECRET", "test-secret-key-at-least-32-bytes-long-ok")
    monkeypatch.setenv("QR_SIGNING_SECRET", "test-qr-signing-secret-at-least-32-bytes")
    monkeypatch.setenv("FILE_ENCRYPTION_KEY", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_STORAGE_DIR", str(tmp_path / "storage"))
    monkeypatch.setenv("AUTH_RATE_LIMIT_PER_MIN", "200")
    get_settings.cache_clear()
    clear_rate_limits()

    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(engine)
    SL = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)

    def override_db():
        db = SL()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    now = datetime.now(UTC)
    pw = hash_password("Pass#12345")

    with SL() as db:
        col1 = College(name="SNU Chennai", slug="snuc", timezone="Asia/Kolkata", city="Chennai")
        col2 = College(name="Other College", slug="other", timezone="Asia/Kolkata", city="Chennai")
        db.add_all([col1, col2])
        db.flush()
        db.add(CollegeDomain(college_id=col1.id, domain="snuc.edu.in", is_active=True))
        db.add(CollegeDomain(college_id=col2.id, domain="other.edu.in", is_active=True))

        admin = User(
            college_id=col1.id,
            email="admin@snuc.edu.in",
            name="Admin",
            role="college_admin",
            status="active",
            is_college_admin=True,
            password_hash=pw,
            email_verified_at=now,
        )
        fac = User(
            college_id=col1.id,
            email="fac@snuc.edu.in",
            name="Faculty Coord",
            role="faculty",
            status="active",
            password_hash=pw,
            email_verified_at=now,
        )
        head1 = User(
            college_id=col1.id,
            email="head1@snuc.edu.in",
            name="Head One",
            role="student",
            status="active",
            password_hash=pw,
            email_verified_at=now,
        )
        head2 = User(
            college_id=col1.id,
            email="head2@snuc.edu.in",
            name="Head Two",
            role="student",
            status="active",
            password_hash=pw,
            email_verified_at=now,
        )
        stu = User(
            college_id=col1.id,
            email="stu@snuc.edu.in",
            name="Aarav Student",
            role="student",
            status="active",
            password_hash=pw,
            email_verified_at=now,
        )
        other_stu = User(
            college_id=col2.id,
            email="other@other.edu.in",
            name="Other College Student",
            role="student",
            status="active",
            password_hash=pw,
            email_verified_at=now,
        )
        db.add_all([admin, fac, head1, head2, stu, other_stu])
        db.flush()

        db.add(
            StudentProfile(
                user_id=stu.id,
                college_id=col1.id,
                reg_number="SNUC24CS001",
                batch="2024",
                grad_year=2028,
                stream="B.Tech CSE",
                specialization="AI & ML",
                class_section="A",
            )
        )
        enc_file = store_encrypted_file(
            db,
            owner_user_id=stu.id,
            college_id=col1.id,
            purpose="id_card",
            raw_bytes=b"\x89PNG\r\n\x1a\nMOCK_ID_CARD_BYTES",
            content_type="image/png",
        )
        db.add(
            IDVerification(
                user_id=stu.id,
                college_id=col1.id,
                id_card_file_id=enc_file.id,
                liveness_prompt="blink",
                status="approved",
            )
        )
        db.commit()

        ids = {
            "college_id": str(col1.id),
            "admin": str(admin.id),
            "fac": str(fac.id),
            "head1": str(head1.id),
            "head2": str(head2.id),
            "stu": str(stu.id),
            "other_stu": str(other_stu.id),
        }

    client = TestClient(app)

    def login(email: str) -> dict[str, str]:
        r = client.post("/api/v1/auth/login", json={"email": email, "password": "Pass#12345"})
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    headers = {
        "admin": login("admin@snuc.edu.in"),
        "fac": login("fac@snuc.edu.in"),
        "head1": login("head1@snuc.edu.in"),
        "head2": login("head2@snuc.edu.in"),
        "stu": login("stu@snuc.edu.in"),
        "other_stu": login("other@other.edu.in"),
    }

    try:
        yield client, SL, ids, headers
    finally:
        app.dependency_overrides.clear()


def test_designated_club_heads_auto_invite_and_visibility_without_verticals(env):
    client, SL, ids, h = env

    # 1. Create club with 1 faculty coordinator and 1 designated club head -> hidden initially
    create_resp = client.post(
        "/api/v1/manage/clubs",
        headers=h["admin"],
        json={
            "name": "Astronomy Guild",
            "description": "Night sky observations",
            "category": "Science",
            "faculty_coordinator_ids": [ids["fac"]],
            "club_head_ids": [ids["head1"]],
        },
    )
    assert create_resp.status_code == 201, create_resp.text
    club_id = create_resp.json()["id"]
    assert create_resp.json()["designated_club_head_ids"] == [ids["head1"]]
    assert create_resp.json()["is_active"] is False

    # Replace designated heads with [head1, head2] before faculty accepts
    put_resp = client.put(
        f"/api/v1/manage/clubs/{club_id}/designated-heads",
        headers=h["admin"],
        json={"club_head_ids": [ids["head1"], ids["head2"]]},
    )
    assert put_resp.status_code == 200, put_resp.text
    assert set(put_resp.json()["designated_club_head_ids"]) == {ids["head1"], ids["head2"]}

    # Reject invalid designated head (faculty user or cross-college user)
    assert (
        client.put(
            f"/api/v1/manage/clubs/{club_id}/designated-heads",
            headers=h["admin"],
            json={"club_head_ids": [ids["fac"]]},
        ).status_code
        == 422
    )

    # 2. Faculty coordinator accepts -> auto-initiates club_head invitations, DB notifications & WS emit_sync targets
    emitted_syncs: list[dict[str, object]] = []
    import app.api.workflows as workflows_mod

    orig_emit_sync = workflows_mod.emit_sync

    def spy_emit_sync(*, college_id, domains, user_ids=(), club_id=None, event_id=None):
        emitted_syncs.append({"domains": tuple(domains), "user_ids": tuple(str(u) for u in user_ids)})
        return orig_emit_sync(college_id=college_id, domains=domains, user_ids=user_ids, club_id=club_id, event_id=event_id)

    workflows_mod.emit_sync = spy_emit_sync
    try:
        fac_inv = next(
            i for i in client.get("/api/v1/clubs/my/invitations", headers=h["fac"]).json() if i["club_id"] == club_id
        )
        accept_fac = client.post(
            f"/api/v1/clubs/invitations/{fac_inv['id']}/respond",
            headers=h["fac"],
            json={"decision": "accepted"},
        )
    finally:
        workflows_mod.emit_sync = orig_emit_sync

    assert accept_fac.status_code == 200, accept_fac.text
    assert len(accept_fac.json()["auto_invited_club_heads"]) == 2
    assert accept_fac.json()["club_is_active"] is False
    assert all(c["id"] != club_id for c in client.get("/api/v1/clubs", headers=h["stu"]).json()["items"])
    assert len(emitted_syncs) == 1
    assert "notifications" in emitted_syncs[0]["domains"]
    assert {ids["fac"], ids["admin"], ids["head1"], ids["head2"]}.issubset(set(emitted_syncs[0]["user_ids"]))
    assert len(emitted_syncs[0]["user_ids"]) == len(set(emitted_syncs[0]["user_ids"]))

    with SL() as db:
        pending_heads = (
            db.query(ClubRoleInvitation)
            .filter(
                ClubRoleInvitation.club_id == UUID(club_id),
                ClubRoleInvitation.role == "club_head",
                ClubRoleInvitation.status == "pending",
            )
            .all()
        )
        assert {str(i.to_user_id) for i in pending_heads} == {ids["head1"], ids["head2"]}
        notif_count = (
            db.query(Notification)
            .filter(Notification.user_id.in_([UUID(ids["head1"]), UUID(ids["head2"])]))
            .count()
        )
        assert notif_count >= 2

    # 3. First head accepts -> STILL hidden while second head is pending
    h1_inv = next(
        i for i in client.get("/api/v1/clubs/my/invitations", headers=h["head1"]).json() if i["club_id"] == club_id
    )
    r1 = client.post(
        f"/api/v1/clubs/invitations/{h1_inv['id']}/respond",
        headers=h["head1"],
        json={"decision": "accepted"},
    )
    assert r1.status_code == 200, r1.text
    assert r1.json()["club_is_active"] is False

    # 4. Second head accepts -> club becomes visible AUTOMATICALLY (no vertical prerequisite!)
    h2_inv = next(
        i for i in client.get("/api/v1/clubs/my/invitations", headers=h["head2"]).json() if i["club_id"] == club_id
    )
    r2 = client.post(
        f"/api/v1/clubs/invitations/{h2_inv['id']}/respond",
        headers=h["head2"],
        json={"decision": "accepted"},
    )
    assert r2.status_code == 200, r2.text
    assert r2.json()["club_is_active"] is True
    assert any(c["id"] == club_id for c in client.get("/api/v1/clubs", headers=h["stu"]).json()["items"])

    # 5. Vertical creation & pending vertical-member invite happen AFTER visibility and keep club visible
    team_resp = client.post(
        f"/api/v1/clubs/{club_id}/teams",
        headers=h["head1"],
        json={"name": "Astrophotography", "description": "Imaging crew"},
    )
    assert team_resp.status_code == 201, team_resp.text
    team_id = team_resp.json()["id"]
    assert team_resp.json()["club_is_active"] is True
    assert (
        client.post(
            f"/api/v1/clubs/teams/{team_id}/invite",
            headers=h["head1"],
            json={"user_id": ids["stu"], "position": "vertical_member"},
        ).status_code
        == 201
    )
    assert any(c["id"] == club_id for c in client.get("/api/v1/clubs", headers=h["stu"]).json()["items"])


def test_club_head_event_specific_qr_and_encrypted_id_photo(env):
    client, SL, ids, h = env

    # Setup an active club with head1 as active club_head
    club_id = client.post(
        "/api/v1/manage/clubs",
        headers=h["admin"],
        json={
            "name": "Robotics Club",
            "faculty_coordinator_ids": [ids["fac"]],
            "club_head_ids": [ids["head1"]],
        },
    ).json()["id"]
    fac_inv = next(
        i for i in client.get("/api/v1/clubs/my/invitations", headers=h["fac"]).json() if i["club_id"] == club_id
    )
    client.post(f"/api/v1/clubs/invitations/{fac_inv['id']}/respond", headers=h["fac"], json={"decision": "accepted"})
    h1_inv = next(
        i for i in client.get("/api/v1/clubs/my/invitations", headers=h["head1"]).json() if i["club_id"] == club_id
    )
    client.post(f"/api/v1/clubs/invitations/{h1_inv['id']}/respond", headers=h["head1"], json={"decision": "accepted"})

    # 1. Generic profile Student Identity QR endpoint is disabled (410)
    assert client.get("/api/v1/identity/qr", headers=h["stu"]).status_code == 410
    assert client.get("/api/v1/identity/qr", headers=h["fac"]).status_code == 410

    # Create two events under Robotics Club + a third event for cancelled-QR verification
    start_at = (datetime.now(UTC) + timedelta(hours=2)).isoformat()
    end_at = (datetime.now(UTC) + timedelta(hours=3)).isoformat()
    ev1_id = client.post(
        "/api/v1/events",
        headers=h["fac"],
        json={
            "club_id": club_id,
            "title": "Robotics Summit",
            "description": "Event 1",
            "category": "Workshop",
            "delivery_mode": "offline",
            "venue": "Hall A",
            "start_at": start_at,
            "end_at": end_at,
            "capacity": 50,
            "od_eligible": True,
        },
    ).json()["id"]
    ev2_id = client.post(
        "/api/v1/events",
        headers=h["fac"],
        json={
            "club_id": club_id,
            "title": "Drone Expo",
            "description": "Event 2",
            "category": "Workshop",
            "delivery_mode": "offline",
            "venue": "Hall B",
            "start_at": (datetime.now(UTC) + timedelta(hours=5)).isoformat(),
            "end_at": (datetime.now(UTC) + timedelta(hours=6)).isoformat(),
            "capacity": 50,
            "od_eligible": False,
        },
    ).json()["id"]

    # Register stu for both events -> separate event-specific cl1. QRs, zero PII in payload
    reg1 = client.post(f"/api/v1/events/{ev1_id}/register", headers=h["stu"], json={}).json()
    reg2 = client.post(f"/api/v1/events/{ev2_id}/register", headers=h["stu"], json={}).json()
    qr1 = reg1["qr_payload"]
    qr2 = reg2["qr_payload"]
    assert qr1.startswith("cl1.")
    assert qr2.startswith("cl1.")
    assert qr1 != qr2
    assert "Aarav" not in qr1 and "SNUC24CS001" not in qr1

    # 2. Unauthorized callers cannot scan or fetch student ID photo (403)
    assert (
        client.post(
            f"/api/v1/clubs/{club_id}/events/{ev1_id}/qr/scan",
            headers=h["stu"],
            json={"qr_payload": qr1},
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"/api/v1/clubs/{club_id}/events/{ev1_id}/qr/scan",
            headers=h["fac"],
            json={"qr_payload": qr1},
        ).status_code
        == 403
    )
    assert (
        client.get(
            f"/api/v1/clubs/{club_id}/identity/students/{ids['stu']}/photo",
            headers=h["stu"],
        ).status_code
        == 403
    )

    # 3. Tampered QR, generic clid1 QR, and cross-event QR are rejected
    assert (
        client.post(
            f"/api/v1/clubs/{club_id}/events/{ev1_id}/qr/scan",
            headers=h["head1"],
            json={"qr_payload": qr1[:-4] + "0000"},
        ).status_code
        == 400
    )
    from app.services.qr_signing import sign_student_identity_qr

    legacy_clid = sign_student_identity_qr(UUID(ids["stu"]), UUID(ids["stu"]))
    assert (
        client.post(
            f"/api/v1/clubs/{club_id}/events/{ev1_id}/qr/scan",
            headers=h["head1"],
            json={"qr_payload": legacy_clid},
        ).status_code
        == 400
    )
    # Cross-event QR: qr2 scanned for ev1_id -> 409
    assert (
        client.post(
            f"/api/v1/clubs/{club_id}/events/{ev1_id}/qr/scan",
            headers=h["head1"],
            json={"qr_payload": qr2},
        ).status_code
        == 409
    )

    # Cancelled registration QR is rejected and wallet/my-registrations returns qr_payload=None
    assert (
        client.post(
            f"/api/v1/events/{ev2_id}/registrations/{reg2['id']}/cancel",
            headers=h["stu"],
        ).status_code
        == 200
    )
    my_regs = client.get("/api/v1/wallet/my-registrations", headers=h["stu"]).json()
    cancelled_reg2 = next(r for r in my_regs if r["id"] == reg2["id"])
    assert cancelled_reg2["status"] == "cancelled"
    assert cancelled_reg2["qr_payload"] is None
    assert (
        client.post(
            f"/api/v1/clubs/{club_id}/events/{ev2_id}/qr/scan",
            headers=h["head1"],
            json={"qr_payload": qr2},
        ).status_code
        == 409
    )

    # 4. Active club_head scans ev1 QR -> gets student details, event/reg/OD status + photo_endpoint
    scan_resp = client.post(
        f"/api/v1/clubs/{club_id}/events/{ev1_id}/qr/scan",
        headers=h["head1"],
        json={"qr_payload": qr1},
    )
    assert scan_resp.status_code == 200, scan_resp.text
    body = scan_resp.json()
    assert body["verified"] is True
    assert body["student_id"] == ids["stu"]
    assert body["name"] == "Aarav Student"
    assert body["reg_number"] == "SNUC24CS001"
    assert body["event_id"] == ev1_id
    assert body["event_title"] == "Robotics Summit"
    assert body["registration_status"] == "confirmed"
    assert body["od_eligible"] is True
    assert body["od_marked"] is True
    assert body["od_status"] == "OD Marked"
    assert body["has_id_photo"] is True
    assert body["photo_endpoint"]

    # 5. Club head fetches decrypted ID photo -> 200 with no-store & IDFileAccessLog audit entry
    photo_resp = client.get(f"/api/v1{body['photo_endpoint']}", headers=h["head1"])
    assert photo_resp.status_code == 200, photo_resp.text
    assert photo_resp.content == b"\x89PNG\r\n\x1a\nMOCK_ID_CARD_BYTES"
    assert "no-store" in photo_resp.headers.get("cache-control", "")

    with SL() as db:
        logs = (
            db.query(IDFileAccessLog)
            .filter(
                IDFileAccessLog.viewer_user_id == UUID(ids["head1"]),
            )
            .all()
        )
        assert len(logs) >= 1


def test_identity_qr_scan_records_activity_attendance_and_updates_od_analysis(env):
    client, SL, ids, h = env

    # Setup active club with fac (faculty_coordinator) and head1 (club_head)
    club_id = client.post(
        "/api/v1/manage/clubs",
        headers=h["admin"],
        json={
            "name": "QR & OD Demo Club",
            "faculty_coordinator_ids": [ids["fac"]],
            "club_head_ids": [ids["head1"]],
        },
    ).json()["id"]
    fac_inv = next(
        i for i in client.get("/api/v1/clubs/my/invitations", headers=h["fac"]).json() if i["club_id"] == club_id
    )
    client.post(f"/api/v1/clubs/invitations/{fac_inv['id']}/respond", headers=h["fac"], json={"decision": "accepted"})
    h1_inv = next(
        i for i in client.get("/api/v1/clubs/my/invitations", headers=h["head1"]).json() if i["club_id"] == club_id
    )
    client.post(f"/api/v1/clubs/invitations/{h1_inv['id']}/respond", headers=h["head1"], json={"decision": "accepted"})

    # Create OD-eligible event under the club
    start_at = (datetime.now(UTC) + timedelta(hours=2)).isoformat()
    end_at = (datetime.now(UTC) + timedelta(hours=3)).isoformat()
    ev_resp = client.post(
        "/api/v1/events",
        headers=h["fac"],
        json={
            "club_id": club_id,
            "title": "CampusLine QR Identity & OD Workshop",
            "description": "Demo workshop",
            "category": "Workshop",
            "delivery_mode": "offline",
            "venue": "Main Auditorium",
            "start_at": start_at,
            "end_at": end_at,
            "capacity": 100,
            "od_eligible": True,
        },
    )
    assert ev_resp.status_code == 201, ev_resp.text
    event_id = ev_resp.json()["id"]

    # Register stu -> confirmed, od_marked initially False, event-specific cl1. QR issued
    reg_resp = client.post(f"/api/v1/events/{event_id}/register", headers=h["stu"], json={})
    assert reg_resp.status_code == 201, reg_resp.text
    assert reg_resp.json()["status"] == "confirmed"
    assert reg_resp.json()["od_marked"] is False
    stu_qr = reg_resp.json()["qr_payload"]
    assert stu_qr.startswith("cl1.")

    # Active club_head scans stu's event-specific QR -> records attendance + OD + notifies fac
    scan_resp = client.post(
        f"/api/v1/clubs/{club_id}/events/{event_id}/qr/scan",
        headers=h["head1"],
        json={"qr_payload": stu_qr},
    )
    assert scan_resp.status_code == 200, scan_resp.text
    body = scan_resp.json()
    assert body["verified"] is True
    assert body["attendance_recorded"] is True
    assert body["event_id"] == event_id
    assert body["od_eligible"] is True
    assert body["od_marked"] is True
    assert body["has_id_photo"] is True

    # Duplicate scan for same student + event -> 409 and no duplicate AttendanceRecord
    dup_resp = client.post(
        f"/api/v1/clubs/{club_id}/events/{event_id}/qr/scan",
        headers=h["head1"],
        json={"qr_payload": stu_qr},
    )
    assert dup_resp.status_code == 409

    # Calling legacy /identity/scan without event_id in body uses event_id from signed cl1 token (no 422)
    dup_legacy_resp = client.post(
        f"/api/v1/clubs/{club_id}/identity/scan",
        headers=h["head1"],
        json={"qr_payload": stu_qr},
    )
    assert dup_legacy_resp.status_code == 409
    with SL() as db:
        assert db.query(AttendanceRecord).count() == 1
        assert (
            db.query(Notification)
            .filter(Notification.user_id == UUID(ids["fac"]), Notification.category == "attendance")
            .count()
            == 1
        )

    # Faculty & College Admin overviews both reflect attended_count=1 and od_marked_count=1
    fac_ov = client.get("/api/v1/events/faculty/activity-overview", headers=h["fac"]).json()
    fac_ev = next(e for e in fac_ov["events"] if e["id"] == event_id)
    assert fac_ev["attended_count"] == 1
    assert fac_ev["od_eligible"] is True
    assert fac_ev["od_marked_count"] == 1

    adm_ov = client.get("/api/v1/events/admin/overview", headers=h["admin"]).json()
    adm_ev = next(e for e in adm_ov if e["id"] == event_id)
    assert adm_ev["attended_count"] == 1
    assert adm_ev["od_eligible"] is True
    assert adm_ev["od_marked_count"] == 1

    # OD CSV export includes stu
    od_csv = client.get(f"/api/v1/events/{event_id}/od/export", headers=h["fac"])
    assert od_csv.status_code == 200
    assert "Aarav Student" in od_csv.text
