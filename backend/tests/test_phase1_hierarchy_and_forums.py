"""Phase 1 security tests for hierarchical authority and strict forum access control."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import get_settings
from app.core.database import Base, get_db
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import AuditLog, College, CollegeDomain, User
from app.models.stage2 import Club, ClubRole, ClubRoleInvitation, ClubTeam, ClubTeamMember
from app.models.stage4 import Forum, ForumMember


@pytest.fixture
def h_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("JWT_SECRET", "unit-test-jwt-secret-key-at-least-32-bytes!!")
    monkeypatch.setenv("FILE_ENCRYPTION_KEY", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
    monkeypatch.setenv("EMAIL_PAYLOAD_ENCRYPTION_KEY", "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=")
    monkeypatch.setenv("LOCAL_STORAGE_DIR", str(tmp_path / "storage"))
    monkeypatch.setenv("MAIL_OUTBOX_DIR", str(tmp_path / "outbox"))
    monkeypatch.setenv("EMAIL_BACKEND", "local_file")
    get_settings.cache_clear()

    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(engine)
    SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    now = datetime.now(UTC)

    with SessionLocal() as db:
        c1 = College(name="Alpha U", slug="alpha-u", is_active=True, verification_suspended=False)
        db.add(c1)
        db.flush()
        db.add(CollegeDomain(college_id=c1.id, domain="alpha.edu", allowed_role="both", is_active=True))

        founder = User(
            college_id=None,
            email="founder@campusline.app",
            password_hash=hash_password("Pass12345!"),
            role="founder",
            status="active",
            name="Founder",
            email_verified_at=now,
        )
        fac_coord = User(
            college_id=c1.id,
            email="coord@alpha.edu",
            password_hash=hash_password("Pass12345!"),
            role="faculty",
            status="active",
            name="Fac Coord",
            email_verified_at=now,
            is_college_admin=True,
        )
        fac_coord2 = User(
            college_id=c1.id,
            email="coord2@alpha.edu",
            password_hash=hash_password("Pass12345!"),
            role="faculty",
            status="active",
            name="Fac Coord Two",
            email_verified_at=now,
        )
        fac_plain = User(
            college_id=c1.id,
            email="plainfac@alpha.edu",
            password_hash=hash_password("Pass12345!"),
            role="faculty",
            status="active",
            name="Plain Faculty",
            email_verified_at=now,
        )
        stu1 = User(
            college_id=c1.id,
            email="stu1@alpha.edu",
            password_hash=hash_password("Pass12345!"),
            role="student",
            status="active",
            name="Student One",
            email_verified_at=now,
        )
        stu2 = User(
            college_id=c1.id,
            email="stu2@alpha.edu",
            password_hash=hash_password("Pass12345!"),
            role="student",
            status="active",
            name="Student Two",
            email_verified_at=now,
        )
        db.add_all([founder, fac_coord, fac_coord2, fac_plain, stu1, stu2])
        db.flush()

        club1 = Club(
            college_id=c1.id,
            name="Aero Club",
            slug="aero-club",
            category="tech",
            description="Aero",
            created_by_user_id=fac_coord.id,
        )
        club2 = Club(
            college_id=c1.id,
            name="Music Club",
            slug="music-club",
            category="cultural",
            description="Music",
            created_by_user_id=fac_coord2.id,
        )
        db.add_all([club1, club2])
        db.flush()

        r_c1_f1 = ClubRole(
            college_id=c1.id,
            club_id=club1.id,
            user_id=fac_coord.id,
            role="faculty_coordinator",
            appointed_by_user_id=fac_coord.id,
        )
        r_c1_f2 = ClubRole(
            college_id=c1.id,
            club_id=club1.id,
            user_id=fac_coord2.id,
            role="faculty_coordinator",
            appointed_by_user_id=fac_coord.id,
        )
        r_c2_f2 = ClubRole(
            college_id=c1.id,
            club_id=club2.id,
            user_id=fac_coord2.id,
            role="faculty_coordinator",
            appointed_by_user_id=fac_coord2.id,
        )
        db.add_all([r_c1_f1, r_c1_f2, r_c2_f2])
        db.commit()

        ids = {
            "c1_id": c1.id,
            "club1_id": str(club1.id),
            "club2_id": str(club2.id),
            "founder_email": founder.email,
            "fac_coord_id": str(fac_coord.id),
            "fac_coord_email": fac_coord.email,
            "fac_coord2_id": str(fac_coord2.id),
            "fac_coord2_email": fac_coord2.email,
            "fac_plain_id": str(fac_plain.id),
            "fac_plain_email": fac_plain.email,
            "stu1_id": str(stu1.id),
            "stu1_email": stu1.email,
            "stu2_id": str(stu2.id),
            "stu2_email": stu2.email,
            "r_c1_f2_id": str(r_c1_f2.id),
        }

    def _override_db():
        db = SessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _override_db
    with TestClient(app) as client:
        yield client, SessionLocal, ids
    app.dependency_overrides.clear()
    engine.dispose()
    get_settings.cache_clear()


def _hdr(client: TestClient, email: str) -> dict[str, str]:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": "Pass12345!"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def test_self_appointment_blocked_and_strict_open_and_restricted_forums(h_env):
    client, SessionLocal, ids = h_env
    fac1_h = _hdr(client, ids["fac_coord_email"])
    fac2_h = _hdr(client, ids["fac_coord2_email"])
    plain_h = _hdr(client, ids["fac_plain_email"])
    stu1_h = _hdr(client, ids["stu1_email"])

    # 1. Self-appointment blocked (409)
    self_inv = client.post(
        f"/api/v1/manage/clubs/{ids['club1_id']}/invitations",
        headers=fac1_h,
        json={"to_user_id": ids["fac_coord_id"], "role": "faculty_coordinator"},
    )
    assert self_inv.status_code == 409

    # 2. Provision community forums for club1 & club2
    p1 = client.post(f"/api/v1/clubs/{ids['club1_id']}/forums/provision-community", headers=fac1_h).json()["forums"]
    p2 = client.post(f"/api/v1/clubs/{ids['club2_id']}/forums/provision-community", headers=fac2_h).json()["forums"]
    open_f1 = next(f["id"] for f in p1 if f["forum_type"] == "general")
    fac_f1 = next(f["id"] for f in p1 if f["forum_type"] == "faculty_coordinators")
    fac_f2 = next(f["id"] for f in p2 if f["forum_type"] == "faculty_coordinators")

    # 3. Unjoined student CANNOT read or post in Open Club Forum (403)
    assert client.get(f"/api/v1/forums/{open_f1}/messages", headers=stu1_h).status_code == 403
    assert client.post(f"/api/v1/forums/{open_f1}/messages", headers=stu1_h, json={"body": "hi"}).status_code == 403

    # 4. Faculty CANNOT discover, view, or join Open Club Forum (404 hidden)
    assert client.post(f"/api/v1/forums/{open_f1}/join", headers=plain_h).status_code in (403, 404)
    assert client.get(f"/api/v1/forums/{open_f1}/messages", headers=plain_h).status_code == 404

    # 5. Student joins Open Club Forum -> can read/post & audit log written
    assert client.post(f"/api/v1/forums/{open_f1}/join", headers=stu1_h).status_code == 200
    assert client.post(f"/api/v1/forums/{open_f1}/messages", headers=stu1_h, json={"body": "Hello Aero!"}).status_code == 201
    assert len(client.get(f"/api/v1/forums/{open_f1}/messages", headers=stu1_h).json()) == 1

    # 6. Restricted forum self-join blocked even for club admin (403)
    assert client.post(f"/api/v1/forums/{fac_f1}/join", headers=fac1_h).status_code == 403

    # 7. Unappointed ordinary faculty blocked from Administrator Forum AND Club Faculty Coordination Forums
    assert client.get("/api/v1/forums/college-faculty", headers=plain_h).status_code == 403
    assert client.get(f"/api/v1/forums/{fac_f1}/messages", headers=plain_h).status_code == 404
    # fac1 (Aero coordinator) CANNOT access Music Club's private faculty_coordinators forum!
    assert client.get(f"/api/v1/forums/{fac_f2}/messages", headers=fac1_h).status_code == 404

    # 8. Open Club Forum is hidden from faculty and college_admin
    fac1_list = client.get(f"/api/v1/forums?club_id={ids['club1_id']}", headers=fac1_h).json()
    assert all(f["id"] != open_f1 for f in fac1_list)

    # 9. Team forum rejects legacy shareable invite-code bypass (410 Gone)
    tm = client.post(f"/api/v1/clubs/{ids['club1_id']}/teams", headers=fac1_h, json={"name": "Documentation"}).json()
    inv = client.post(f"/api/v1/forums/{tm['forum_id']}/invites", headers=fac1_h, json={"ttl_hours": 2}).json()
    assert client.post(f"/api/v1/forums/join-by-invite?code={inv['code']}", headers=stu1_h).status_code == 410

    with SessionLocal() as db:
        actions = {a.action for a in db.query(AuditLog).all()}
        assert "forum.member_joined" in actions
        assert "forum.invite_created" in actions


def test_role_revocation_and_deactivation_revoke_appointments_and_forums(h_env):
    client, SessionLocal, ids = h_env
    founder_h = _hdr(client, ids["founder_email"])
    fac1_h = _hdr(client, ids["fac_coord_email"])
    fac2_h = _hdr(client, ids["fac_coord2_email"])

    # Provision club1 community forums & college faculty forum
    p1 = client.post(f"/api/v1/clubs/{ids['club1_id']}/forums/provision-community", headers=fac1_h).json()["forums"]
    fac_f1 = next(f["id"] for f in p1 if f["forum_type"] == "faculty_coordinators")
    cf = client.get("/api/v1/forums/college-faculty", headers=fac2_h)
    assert cf.status_code == 200
    cf_id = cf.json()["id"]

    # Removing another faculty coordinator requires College Admin authority (or explicit manage_faculty_roles).
    assert client.delete(f"/api/v1/manage/clubs/{ids['club1_id']}/roles/{ids['r_c1_f2_id']}", headers=fac1_h).status_code == 403
    with SessionLocal() as db:
        from app.models.stage1 import User as _U

        u_fac1 = db.query(_U).filter(_U.email == ids["fac_coord_email"]).one()
        u_fac1.role = "college_admin"
        db.commit()
    fac1_admin_h = _hdr(client, ids["fac_coord_email"])
    # Removing fac2's coordinator role in club1 immediately removes club1 faculty_coordinators forum access
    rem = client.delete(f"/api/v1/manage/clubs/{ids['club1_id']}/roles/{ids['r_c1_f2_id']}", headers=fac1_admin_h)
    assert rem.status_code == 200, rem.text
    assert client.get(f"/api/v1/forums/{fac_f1}/messages", headers=fac2_h).status_code == 404

    # Still coordinator in club2 -> keeps Administrator Forum access
    assert client.get("/api/v1/forums/college-faculty", headers=fac2_h).status_code == 200

    # Create a pending role invitation and team membership for fac2, then disable fac2
    with SessionLocal() as db:
        c1_id = ids["c1_id"]
        tm = db.query(ClubTeam).filter(ClubTeam.club_id == __import__("uuid").UUID(ids["club1_id"])).first()
        if tm is None:
            tm = ClubTeam(
                college_id=c1_id,
                club_id=__import__("uuid").UUID(ids["club1_id"]),
                name="Ops",
                description="Ops",
                created_by_user_id=__import__("uuid").UUID(ids["fac_coord_id"]),
            )
            db.add(tm)
            db.flush()
        db.add(
            ClubTeamMember(
                team_id=tm.id,
                user_id=__import__("uuid").UUID(ids["fac_coord2_id"]),
                college_id=c1_id,
                status="accepted",
                invited_by_user_id=__import__("uuid").UUID(ids["fac_coord_id"]),
            )
        )
        db.add(
            ClubRoleInvitation(
                college_id=c1_id,
                club_id=__import__("uuid").UUID(ids["club2_id"]),
                from_user_id=__import__("uuid").UUID(ids["fac_coord_id"]),
                to_user_id=__import__("uuid").UUID(ids["fac_coord2_id"]),
                role="faculty_advisor",
                status="pending",
                expires_at=datetime.now(UTC) + timedelta(days=2),
            )
            if hasattr(ClubRoleInvitation, "expires_at")
            else ClubRoleInvitation(
                college_id=c1_id,
                club_id=__import__("uuid").UUID(ids["club2_id"]),
                from_user_id=__import__("uuid").UUID(ids["fac_coord_id"]),
                to_user_id=__import__("uuid").UUID(ids["fac_coord2_id"]),
                role="faculty_advisor",
                status="pending",
            )
        )
        db.commit()

    dis = client.post(
        f"/api/v1/founder/users/{ids['fac_coord2_id']}/disable",
        headers=founder_h,
        json={"reason": "Left university"},
    )
    assert dis.status_code == 200, dis.text
    d = dis.json()
    assert d["revoked_club_roles"] >= 1
    assert d["removed_restricted_forum_memberships"] >= 1

    with SessionLocal() as db:
        fid2 = __import__("uuid").UUID(ids["fac_coord2_id"])
        assert db.query(ClubRole).filter(ClubRole.user_id == fid2, ClubRole.removed_at.is_(None)).count() == 0
        assert db.query(ClubRoleInvitation).filter(ClubRoleInvitation.to_user_id == fid2, ClubRoleInvitation.status == "pending").count() == 0
        assert db.query(ClubTeamMember).filter(ClubTeamMember.user_id == fid2, ClubTeamMember.status == "accepted").count() == 0
        assert db.query(ForumMember).filter(ForumMember.user_id == fid2, ForumMember.forum_id == __import__("uuid").UUID(cf_id)).count() == 0
        assert db.query(Forum).filter(Forum.id == __import__("uuid").UUID(cf_id)).count() == 1
        assert db.query(AuditLog).filter(AuditLog.action == "forum.member_removed").count() >= 2
