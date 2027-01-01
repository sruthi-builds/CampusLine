"""End-to-end tests for Master Club Lifecycle (3-condition visibility), Forum Authority, Events, Fests & QR."""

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
from app.models.stage1 import College, CollegeDomain, User
from app.models.stage2 import Club, ClubRole
from app.models.stage4 import Fest, FestCoordinator, FestPass
from app.services.razorpay_service import compute_payment_signature


@pytest.fixture()
def env(monkeypatch):
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("JWT_SECRET", "test-secret-key-at-least-32-bytes-long-ok")
    monkeypatch.setenv("QR_SIGNING_SECRET", "test-qr-signing-secret-at-least-32-bytes")
    monkeypatch.setenv("RAZORPAY_MODE", "test")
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
        col = College(name="SNU Chennai", slug="snuc", timezone="Asia/Kolkata", city="Chennai")
        db.add(col)
        db.flush()
        db.add(CollegeDomain(college_id=col.id, domain="snuc.edu.in", is_active=True))

        admin = User(college_id=col.id, email="admin@snuc.edu.in", name="Admin", role="college_admin", status="active", is_college_admin=True, password_hash=pw, email_verified_at=now)
        fac1 = User(college_id=col.id, email="fac1@snuc.edu.in", name="Fac Coord", role="faculty", status="active", password_hash=pw, email_verified_at=now)
        fac2 = User(college_id=col.id, email="fac2@snuc.edu.in", name="Fac Advisor", role="faculty", status="active", password_hash=pw, email_verified_at=now)
        head1 = User(college_id=col.id, email="head1@snuc.edu.in", name="Club Head", role="student", status="active", password_hash=pw, email_verified_at=now)
        stu1 = User(college_id=col.id, email="stu1@snuc.edu.in", name="Member Student", role="student", status="active", password_hash=pw, email_verified_at=now)
        stu2 = User(college_id=col.id, email="stu2@snuc.edu.in", name="Ordinary Student", role="student", status="active", password_hash=pw, email_verified_at=now)
        db.add_all([admin, fac1, fac2, head1, stu1, stu2])
        db.commit()

        ids = {
            "college_id": str(col.id),
            "admin": str(admin.id),
            "fac1": str(fac1.id),
            "fac2": str(fac2.id),
            "head1": str(head1.id),
            "stu1": str(stu1.id),
            "stu2": str(stu2.id),
        }

    client = TestClient(app)

    def login(email: str) -> dict[str, str]:
        r = client.post("/api/v1/auth/login", json={"email": email, "password": "Pass#12345"})
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    headers = {
        "admin": login("admin@snuc.edu.in"),
        "fac1": login("fac1@snuc.edu.in"),
        "fac2": login("fac2@snuc.edu.in"),
        "head1": login("head1@snuc.edu.in"),
        "stu1": login("stu1@snuc.edu.in"),
        "stu2": login("stu2@snuc.edu.in"),
    }

    yield client, SL, ids, headers

    clear_rate_limits()
    app.dependency_overrides.clear()
    engine.dispose()
    get_settings.cache_clear()


def test_scenario_a_and_b_club_lifecycle_3_condition_visibility(env):
    client, SL, ids, h = env

    # 1. Admin creates club with coordinator (fac1) and advisor (fac2)
    c_resp = client.post(
        "/api/v1/manage/clubs",
        headers=h["admin"],
        json={
            "name": "Quantum Computing Guild",
            "category": "Technical",
            "description": "Quantum algorithms and hardware",
            "faculty_coordinator_ids": [ids["fac1"]],
            "faculty_advisor_ids": [ids["fac2"]],
        },
    )
    assert c_resp.status_code == 201, c_resp.text
    club_id = c_resp.json()["id"]
    assert c_resp.json()["approval_status"] == "pending_approval"
    assert c_resp.json()["is_active"] is False

    # Cannot invite club_head before coordinator accepts (403 for admin without MANAGE_STUDENT_COORDS, 409 for pending club)
    early_head = client.post(
        f"/api/v1/manage/clubs/{club_id}/invitations",
        headers=h["admin"],
        json={"to_user_id": ids["head1"], "role": "club_head"},
    )
    assert early_head.status_code in (403, 409)

    # 2. Coordinator accepts; advisor remains PENDING -> pending advisor does NOT block approval_status!
    fac1_inv = next(i for i in client.get("/api/v1/clubs/my/invitations", headers=h["fac1"]).json() if i["club_id"] == club_id)
    assert client.post(f"/api/v1/clubs/invitations/{fac1_inv['id']}/respond", headers=h["fac1"], json={"decision": "accepted"}).status_code == 200
    with SL() as db:
        club = db.query(Club).filter(Club.id == UUID(club_id)).one()
        assert club.approval_status == "approved"
        assert club.is_active is False  # Still hidden until club head + vertical!

    # 3. Coordinator invites club head -> club head accepts -> club becomes visible immediately (no vertical prerequisite!)
    ch_inv = client.post(
        f"/api/v1/manage/clubs/{club_id}/invitations",
        headers=h["fac1"],
        json={"to_user_id": ids["head1"], "role": "club_head"},
    )
    assert ch_inv.status_code == 201, ch_inv.text
    assert client.post(f"/api/v1/clubs/invitations/{ch_inv.json()['id']}/respond", headers=h["head1"], json={"decision": "accepted"}).status_code == 200
    assert any(c["id"] == club_id for c in client.get("/api/v1/clubs", headers=h["stu2"]).json()["items"])

    # 4. Club head cannot complete vertical setup before creating a vertical (409)
    assert client.post(f"/api/v1/clubs/{club_id}/verticals/complete", headers=h["head1"]).status_code == 409

    # Create vertical after club visibility -> club remains active/visible
    v_resp = client.post(
        f"/api/v1/clubs/{club_id}/teams",
        headers=h["head1"],
        json={"name": "Research", "description": "Quantum papers"},
    )
    assert v_resp.status_code == 201, v_resp.text
    team_id = v_resp.json()["id"]
    assert v_resp.json()["club_is_active"] is True
    assert any(c["id"] == club_id for c in client.get("/api/v1/clubs", headers=h["stu2"]).json()["items"])

    # Unauthorized roles (faculty coordinator, advisor, admin, ordinary student) CANNOT complete vertical setup (403)
    for role_key in ("fac1", "fac2", "admin", "stu2"):
        assert client.post(f"/api/v1/clubs/{club_id}/verticals/complete", headers=h[role_key]).status_code == 403

    # Invite vertical member (left pending) -> pending vertical-member invitation must NOT block completion or visibility
    assert (
        client.post(
            f"/api/v1/clubs/teams/{team_id}/invite",
            headers=h["head1"],
            json={"user_id": ids["stu1"], "position": "vertical_member"},
        ).status_code
        == 201
    )

    # Authorized club head explicitly completes vertical setup -> club becomes visible!
    comp = client.post(f"/api/v1/clubs/{club_id}/verticals/complete", headers=h["head1"])
    assert comp.status_code == 200, comp.text
    assert comp.json()["verticals_configured"] is True
    assert comp.json()["is_active"] is True
    assert any(c["id"] == club_id for c in client.get("/api/v1/clubs", headers=h["stu2"]).json()["items"])

    # Subsequent edit by club head preserves verticals_configured & club visibility consistently
    v_patch = client.patch(
        f"/api/v1/clubs/teams/{team_id}",
        headers=h["head1"],
        json={"name": "Quantum Research", "description": "Updated desc"},
    )
    assert v_patch.status_code == 200
    assert v_patch.json()["name"] == "Quantum Research"
    assert any(c["id"] == club_id for c in client.get("/api/v1/clubs", headers=h["stu2"]).json()["items"])


def test_scenario_b_negative_declined_resend_and_forum_authority(env):
    client, SL, ids, h = env

    # Create club with fac1 as coordinator
    c_resp = client.post(
        "/api/v1/manage/clubs",
        headers=h["admin"],
        json={"name": "Drama Society", "faculty_coordinator_ids": [ids["fac1"]]},
    ).json()
    club_id = c_resp["id"]
    inv_id = next(i["id"] for i in client.get("/api/v1/clubs/my/invitations", headers=h["fac1"]).json() if i["club_id"] == club_id)

    # Decline -> club becomes rejected
    assert client.post(f"/api/v1/clubs/invitations/{inv_id}/respond", headers=h["fac1"], json={"decision": "declined"}).status_code == 200
    with SL() as db:
        assert db.query(Club).filter(Club.id == UUID(club_id)).one().approval_status == "rejected"

    # Admin resends invitation -> returns to pending_approval; fac1 accepts -> approved
    resend = client.post(f"/api/v1/manage/clubs/{club_id}/invitations/{inv_id}/resend", headers=h["admin"])
    assert resend.status_code == 200, resend.text
    assert resend.json()["status"] == "pending"
    assert client.post(f"/api/v1/clubs/invitations/{inv_id}/respond", headers=h["fac1"], json={"decision": "accepted"}).status_code == 200

    # Appoint head1 as club_head and create a private club_members forum
    ch_inv = client.post(
        f"/api/v1/manage/clubs/{club_id}/invitations",
        headers=h["fac1"],
        json={"to_user_id": ids["head1"], "role": "club_head"},
    ).json()
    assert client.post(f"/api/v1/clubs/invitations/{ch_inv['id']}/respond", headers=h["head1"], json={"decision": "accepted"}).status_code == 200

    f_resp = client.post(
        "/api/v1/forums",
        headers=h["fac1"],
        json={"club_id": club_id, "name": "Internal Members", "visibility": "private_visible", "forum_type": "club_members"},
    )
    assert f_resp.status_code == 201, f_resp.text
    fid = f_resp.json()["id"]

    # While active faculty_coordinator (fac1) exists:
    # - club_head (head1) CANNOT invite/manage forum members (403)
    assert (
        client.post(
            f"/api/v1/forums/{fid}/invitations",
            headers=h["head1"],
            json={"target_user_id": ids["stu1"]},
        ).status_code
        == 403
    )
    # - faculty_coordinator (fac1) CAN invite forum members (201)
    assert (
        client.post(
            f"/api/v1/forums/{fid}/invitations",
            headers=h["fac1"],
            json={"target_user_id": ids["stu1"]},
        ).status_code
        == 201
    )

    # When NO active faculty_coordinator exists, club_head assumes forum membership authority!
    with SL() as db:
        row = (
            db.query(ClubRole)
            .filter(ClubRole.club_id == UUID(club_id), ClubRole.role == "faculty_coordinator")
            .one()
        )
        row.removed_at = datetime.now(UTC)
        db.commit()

    assert (
        client.post(
            f"/api/v1/forums/{fid}/invitations",
            headers=h["head1"],
            json={"target_user_id": ids["stu2"]},
        ).status_code
        == 201
    )


def test_scenario_d_fest_pass_qr_and_coordinator_scan(env):
    client, SL, ids, h = env
    now = datetime.now(UTC)
    with SL() as db:
        cid = UUID(ids["college_id"])
        fest = Fest(
            college_id=cid,
            name="E2E Fest",
            description="End to end fest",
            start_at=now - timedelta(minutes=15),
            end_at=now + timedelta(hours=5),
            is_paid=True,
            pass_price_paise=49900,
            pass_capacity=50,
            is_published=True,
            created_by_user_id=UUID(ids["admin"]),
        )
        db.add(fest)
        db.flush()
        db.add(FestCoordinator(college_id=cid, fest_id=fest.id, user_id=UUID(ids["fac1"]), appointed_by_user_id=UUID(ids["admin"])))
        fp = FestPass(college_id=cid, fest_id=fest.id, name="General Admission Pass", pass_type="common", price_paise=49900, capacity=50)
        db.add(fp)
        db.commit()
        fest_id, pass_id = str(fest.id), str(fp.id)

    # Purchase -> Razorpay test confirm -> QR scan by authorized coordinator -> repeat rejected
    p = client.post(f"/api/v1/fests/passes/{pass_id}/purchase", headers=h["stu1"], json={"selected_event_ids": []}).json()
    oid = p["payment_order"]["provider_order_id"]
    sig = compute_payment_signature(oid, "pay_e2e_1")
    conf = client.post("/api/v1/payments/fest-confirm", headers=h["stu1"], json={"provider_order_id": oid, "provider_payment_id": "pay_e2e_1", "razorpay_signature": sig}).json()
    assert conf["status"] == "confirmed"
    qr = conf["qr_payload"]
    assert client.post(f"/api/v1/fests/{fest_id}/attendance/scan", headers=h["stu1"], json={"qr_payload": qr}).status_code == 403
    assert client.post(f"/api/v1/fests/{fest_id}/attendance/scan", headers=h["fac1"], json={"qr_payload": qr}).status_code == 200
    assert client.post(f"/api/v1/fests/{fest_id}/attendance/scan", headers=h["fac1"], json={"qr_payload": qr}).status_code == 409


def test_samatva_deactivation_and_qualifying_clubs_preservation(env):
    client, SL, ids, h = env
    from app.models.stage2 import ClubTeam
    from app.models.stage4 import Forum

    with SL() as db:
        cid = UUID(ids["college_id"])
        # 3 qualifying active clubs (coordinator + club_head + vertical)
        qualifying_ids = []
        for idx in range(1, 4):
            qc = Club(
                college_id=cid,
                name=f"Qualifying Club {idx}",
                slug=f"qualifying-club-{idx}",
                description="Complete club",
                category="Technical",
                is_active=True,
                approval_status="approved",
                verticals_configured_at=None,
                created_by_user_id=UUID(ids["admin"]),
            )
            db.add(qc)
            db.flush()
            db.add(ClubRole(college_id=cid, club_id=qc.id, user_id=UUID(ids["fac1"]), role="faculty_coordinator", appointed_by_user_id=UUID(ids["admin"])))
            db.add(ClubRole(college_id=cid, club_id=qc.id, user_id=UUID(ids["head1"]), role="club_head", appointed_by_user_id=UUID(ids["fac1"])))
            db.add(ClubTeam(college_id=cid, club_id=qc.id, name="Technical", description="Tech", created_by_user_id=UUID(ids["head1"])))
            qualifying_ids.append(str(qc.id))

        # 1 incomplete legacy active club (Samatva: 0 coords, 0 heads, 0 verticals, 1 public forum)
        samatva = Club(
            college_id=cid,
            name="Samatva",
            slug="samatva",
            description="Incomplete club",
            category="General",
            is_active=True,
            approval_status="approved",
            verticals_configured_at=None,
            created_by_user_id=UUID(ids["admin"]),
        )
        db.add(samatva)
        db.flush()
        sam_forum = Forum(
            college_id=cid,
            club_id=samatva.id,
            name="Samatva Open Forum",
            description="Public forum",
            visibility="public",
            posting_policy="everyone",
            forum_type="general",
            created_by_user_id=UUID(ids["admin"]),
        )
        db.add(sam_forum)
        db.commit()
        sam_id = str(samatva.id)
        sam_forum_id = str(sam_forum.id)

        # Apply the exact Migration 0020 SQL semantics:
        from sqlalchemy import text

        db.execute(
            text(
                """
                UPDATE clubs
                SET verticals_configured_at = CURRENT_TIMESTAMP
                WHERE is_active = TRUE
                  AND verticals_configured_at IS NULL
                  AND EXISTS (SELECT 1 FROM club_teams t WHERE t.club_id = clubs.id);
                """
            )
        )
        db.execute(
            text(
                """
                UPDATE clubs
                SET is_active = FALSE
                WHERE is_active = TRUE
                  AND (
                    NOT EXISTS (SELECT 1 FROM club_roles r WHERE r.club_id = clubs.id AND r.role = 'faculty_coordinator' AND r.removed_at IS NULL)
                    OR NOT EXISTS (SELECT 1 FROM club_roles r WHERE r.club_id = clubs.id AND r.role = 'club_head' AND r.removed_at IS NULL)
                    OR EXISTS (SELECT 1 FROM club_role_invitations i WHERE i.club_id = clubs.id AND i.role = 'club_head' AND i.status = 'pending')
                    OR NOT EXISTS (SELECT 1 FROM club_teams t WHERE t.club_id = clubs.id)
                  );
                """
            )
        )
        db.commit()
        db.expire_all()

        # Verify 3 qualifying clubs remain active & vertically configured, while Samatva is inactive & NOT vertically configured
        for qid in qualifying_ids:
            row = db.query(Club).filter(Club.id == UUID(qid)).one()
            assert row.is_active is True
            assert row.verticals_configured_at is not None
        sam_row = db.query(Club).filter(Club.id == UUID(sam_id)).one()
        assert sam_row.is_active is False
        assert sam_row.verticals_configured_at is None
        # Samatva's forum record remains intact
        assert db.query(Forum).filter(Forum.id == UUID(sam_forum_id)).first() is not None

    # Student directory hides Samatva and shows all 3 qualifying clubs
    listed_ids = {c["id"] for c in client.get("/api/v1/clubs", headers=h["stu2"]).json()["items"]}
    assert sam_id not in listed_ids
    for qid in qualifying_ids:
        assert qid in listed_ids

    # New incomplete club remains inactive
    new_club = client.post(
        "/api/v1/manage/clubs",
        headers=h["admin"],
        json={"name": "New Strict Club", "faculty_coordinator_ids": [ids["fac1"]]},
    ).json()
    assert new_club["is_active"] is False

    # Samatva can still become active later ONLY if it completes all 3 lifecycle conditions
    inv_coord = client.post(
        f"/api/v1/manage/clubs/{sam_id}/invitations",
        headers=h["admin"],
        json={"to_user_id": ids["fac1"], "role": "faculty_coordinator"},
    ).json()
    assert client.post(f"/api/v1/clubs/invitations/{inv_coord['id']}/respond", headers=h["fac1"], json={"decision": "accepted"}).status_code == 200
    inv_head = client.post(
        f"/api/v1/manage/clubs/{sam_id}/invitations",
        headers=h["fac1"],
        json={"to_user_id": ids["head1"], "role": "club_head"},
    ).json()
    assert client.post(f"/api/v1/clubs/invitations/{inv_head['id']}/respond", headers=h["head1"], json={"decision": "accepted"}).status_code == 200
    assert client.post(f"/api/v1/clubs/{sam_id}/teams", headers=h["head1"], json={"name": "Core"}).status_code == 201
    comp = client.post(f"/api/v1/clubs/{sam_id}/verticals/complete", headers=h["head1"])
    assert comp.status_code == 200 and comp.json()["is_active"] is True
