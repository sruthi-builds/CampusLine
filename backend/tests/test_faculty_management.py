"""PR #5 tests: faculty club management, student_coordinator form rights, handovers, and founder recovery."""

from __future__ import annotations

import os
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db, set_rls_context
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.stage1 import AuditLog, College, Notification, User, UserSession
from app.models.stage2 import Club, ClubApplication, ClubRole

PG_MIG_URL = os.getenv("TEST_STAGE2B_MIGRATION_URL") or os.getenv("TEST_STUDENT_CLUBS_MIGRATION_URL")
PG_APP_URL = os.getenv("TEST_STAGE2B_APP_URL") or os.getenv("TEST_STUDENT_CLUBS_APP_URL")


def _auth(db, user: User) -> dict[str, str]:
    sess = UserSession(
        user_id=user.id,
        refresh_token_hash=uuid.uuid4().hex + uuid.uuid4().hex,
        expires_at=datetime.now(UTC) + timedelta(days=7),
    )
    db.add(sess)
    db.flush()
    token, _ = create_access_token(
        user_id=user.id,
        session_id=sess.id,
        role=user.role,
        college_id=user.college_id,
        status=user.status,
    )
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture()
def mgmt_env():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(engine)
    SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)

    def override_get_db():
        db = SessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db

    with SessionLocal() as db:
        c1 = College(name="Alpha U", slug="alpha-u", timezone="Asia/Kolkata")
        c2 = College(name="Beta U", slug="beta-u", timezone="Asia/Kolkata")
        db.add_all([c1, c2])
        db.flush()

        pw = hash_password("TestPass#123")
        now = datetime.now(UTC)

        def mk(college_id, email, role, status="active"):
            u = User(
                college_id=college_id,
                email=email,
                password_hash=pw,
                role=role,
                status=status,
                name=email.split("@")[0],
                email_verified_at=now,
            )
            db.add(u)
            db.flush()
            return u

        founder = mk(None, "founder@campusline.app", "founder")
        fac1 = mk(c1.id, "fac1@alpha.edu", "college_admin")
        fac1_b = mk(c1.id, "fac1b@alpha.edu", "faculty")
        adv1 = mk(c1.id, "adv1@alpha.edu", "faculty")
        stu_coord = mk(c1.id, "sc@alpha.edu", "student")
        stu_app = mk(c1.id, "sa@alpha.edu", "student")
        fac2 = mk(c2.id, "fac2@beta.edu", "faculty")

        headers = {
            "founder": _auth(db, founder),
            "fac1": _auth(db, fac1),
            "fac1_b": _auth(db, fac1_b),
            "adv1": _auth(db, adv1),
            "stu_coord": _auth(db, stu_coord),
            "stu_app": _auth(db, stu_app),
            "fac2": _auth(db, fac2),
        }
        db.commit()
        ids = {
            "c1": c1.id,
            "fac1": fac1.id,
            "fac1_b": fac1_b.id,
            "adv1": adv1.id,
            "stu_coord": stu_coord.id,
            "stu_app": stu_app.id,
            "fac2": fac2.id,
        }

    with TestClient(app) as client:
        yield client, SessionLocal, headers, ids

    app.dependency_overrides.pop(get_db, None)
    engine.dispose()


def test_faculty_club_lifecycle_rbac_roles_and_handovers(mgmt_env):
    client, SessionLocal, headers, ids = mgmt_env

    # Students & founders cannot create clubs.
    assert client.post("/api/v1/manage/clubs", headers=headers["stu_app"], json={"name": "Nope", "slug": "nope-club"}).status_code == 403
    assert client.post("/api/v1/manage/clubs", headers=headers["founder"], json={"name": "Nope", "slug": "nope-club"}).status_code == 403

    # Faculty creates club -> atomic faculty_coordinator role.
    created = client.post(
        "/api/v1/manage/clubs",
        headers=headers["fac1"],
        json={
            "name": "Robotics Guild",
            "slug": "robotics-guild",
            "category": "Tech",
            "joining_mode": "application",
            "faculty_coordinator_ids": [str(ids["fac1_b"])],
            "application_form_json": [{"id": "why", "label": "Why?", "type": "text", "required": True}],
        },
    )
    assert created.status_code == 201
    club_id = created.json()["id"]
    # College Admin creator is NOT silently auto-assigned as faculty_coordinator.
    assert created.json()["my_roles"] == []
    # Seed accepted faculty_coordinator role for fac1 and approve club to exercise coordinator governance & handovers below.
    with SessionLocal() as db:
        from app.models.stage2 import ClubRole

        club_row = db.query(Club).filter(Club.id == uuid.UUID(club_id)).one()
        club_row.approval_status = "approved"
        club_row.is_active = True
        db.add(
            ClubRole(
                college_id=ids["c1"],
                club_id=uuid.UUID(club_id),
                user_id=ids["fac1"],
                role="faculty_coordinator",
                permissions_json={},
                appointed_by_user_id=ids["fac1_b"],
            )
        )
        db.commit()

    # Duplicate slug -> 409.
    dup = client.post(
        "/api/v1/manage/clubs",
        headers=headers["fac1"],
        json={"name": "Dup", "slug": "robotics-guild", "faculty_coordinator_ids": [str(ids["fac1_b"])]},
    )
    assert dup.status_code == 409

    # Cross-college faculty gets 404.
    assert client.get(f"/api/v1/manage/clubs/{club_id}/members", headers=headers["fac2"]).status_code == 404

    # Direct silent coordinator/advisor appointment endpoint is closed (409 -> use invitations).
    assert (
        client.post(
            f"/api/v1/manage/clubs/{club_id}/roles",
            headers=headers["fac1"],
            json={"user_id": str(ids["adv1"]), "role": "faculty_advisor", "custom_title": "Mentor"},
        ).status_code
        == 409
    )

    # Role compatibility & empty permissions_json enforced on invitations too.
    assert (
        client.post(
            f"/api/v1/manage/clubs/{club_id}/invitations",
            headers=headers["fac1"],
            json={"to_user_id": str(ids["stu_app"]), "role": "faculty_advisor"},
        ).status_code
        == 422
    )
    assert (
        client.post(
            f"/api/v1/manage/clubs/{club_id}/roles",
            headers=headers["fac1"],
            json={"user_id": str(ids["stu_app"]), "role": "club_head", "permissions_json": {"admin": True}},
        ).status_code
        == 403
    )

    # Invite & accept advisor + student_coordinator.
    inv_adv = client.post(
        f"/api/v1/manage/clubs/{club_id}/invitations",
        headers=headers["fac1"],
        json={"to_user_id": str(ids["adv1"]), "role": "faculty_advisor", "custom_title": "Mentor"},
    )
    assert inv_adv.status_code == 201
    assert (
        client.post(
            f"/api/v1/clubs/invitations/{inv_adv.json()['id']}/respond",
            headers=headers["adv1"],
            json={"decision": "accepted"},
        ).status_code
        == 200
    )
    inv_sc = client.post(
        f"/api/v1/manage/clubs/{club_id}/invitations",
        headers=headers["fac1"],
        json={"to_user_id": str(ids["stu_coord"]), "role": "club_head", "custom_title": "President"},
    )
    assert inv_sc.status_code == 201
    assert (
        client.post(
            f"/api/v1/clubs/invitations/{inv_sc.json()['id']}/respond",
            headers=headers["stu_coord"],
            json={"decision": "accepted"},
        ).status_code
        == 200
    )
    adv_mems = client.get(f"/api/v1/manage/clubs/{club_id}/members", headers=headers["fac1"]).json()["items"]
    adv_role_id = next(m["id"] for m in adv_mems if m["user_id"] == str(ids["adv1"]) and m["role"] == "faculty_advisor")
    sc_role_id = next(m["id"] for m in adv_mems if m["user_id"] == str(ids["stu_coord"]) and m["role"] == "club_head")

    # Advisor is strictly read-only.
    assert client.get(f"/api/v1/manage/clubs/{club_id}/members", headers=headers["adv1"]).status_code == 200
    assert client.get(f"/api/v1/manage/clubs/{club_id}/applications", headers=headers["adv1"]).status_code == 200
    assert client.get(f"/api/v1/manage/clubs/{club_id}/handovers", headers=headers["adv1"]).status_code == 200
    assert client.patch(f"/api/v1/manage/clubs/{club_id}", headers=headers["adv1"], json={"name": "Hack"}).status_code == 403
    assert client.patch(f"/api/v1/manage/clubs/{club_id}/payments", headers=headers["adv1"], json={"payments_disabled": True}).status_code == 403

    # Student submits application; student_coordinator edits form AND approves app,
    # but CANNOT edit club settings, toggle payments, or appoint/remove roles.
    app_resp = client.post(
        f"/api/v1/clubs/{club_id}/applications",
        headers=headers["stu_app"],
        json={"answers_json": {"why": "Love bots"}},
    )
    assert app_resp.status_code == 201
    app_id = app_resp.json()["id"]

    assert (
        client.put(
            f"/api/v1/manage/clubs/{club_id}/application-form",
            headers=headers["stu_coord"],
            json={"application_form_json": [{"id": "goal", "label": "Goal?", "type": "text", "required": True}]},
        ).status_code
        == 200
    )
    assert client.patch(f"/api/v1/manage/clubs/{club_id}", headers=headers["stu_coord"], json={"name": "Hack"}).status_code == 403
    assert client.patch(f"/api/v1/manage/clubs/{club_id}/payments", headers=headers["stu_coord"], json={"payments_disabled": True}).status_code == 403
    assert client.delete(f"/api/v1/manage/clubs/{club_id}/roles/{adv_role_id}", headers=headers["stu_coord"]).status_code == 403
    assert client.delete(f"/api/v1/manage/clubs/{club_id}/roles/{sc_role_id}", headers=headers["stu_coord"]).status_code == 200
    # Note: self-leave IS allowed for student_coordinator above; re-invite & accept:
    inv_sc2 = client.post(
        f"/api/v1/manage/clubs/{club_id}/invitations",
        headers=headers["fac1"],
        json={"to_user_id": str(ids["stu_coord"]), "role": "club_head"},
    )
    assert inv_sc2.status_code == 201
    assert (
        client.post(
            f"/api/v1/clubs/invitations/{inv_sc2.json()['id']}/respond",
            headers=headers["stu_coord"],
            json={"decision": "accepted"},
        ).status_code
        == 200
    )
    dec = client.post(
        f"/api/v1/manage/clubs/{club_id}/applications/{app_id}/decision",
        headers=headers["stu_coord"],
        json={"decision": "approved", "review_note": "Welcome!"},
    )
    assert dec.status_code == 200 and dec.json()["status"] == "approved"
    # Re-deciding -> 409.
    assert (
        client.post(
            f"/api/v1/manage/clubs/{club_id}/applications/{app_id}/decision",
            headers=headers["fac1"],
            json={"decision": "rejected"},
        ).status_code
        == 409
    )
    # Approved student now holds active `member` role.
    mems = client.get("/api/v1/clubs/my/memberships", headers=headers["stu_app"]).json()
    assert [m["role"] for m in mems] == ["member"]

    # Toggle payments & joining mode by faculty coordinator.
    assert client.patch(f"/api/v1/manage/clubs/{club_id}/payments", headers=headers["fac1"], json={"payments_disabled": True}).status_code == 200
    assert client.patch(f"/api/v1/manage/clubs/{club_id}", headers=headers["fac1"], json={"joining_mode": "open"}).json()["joining_mode"] == "open"

    # Sole active faculty coordinator cannot remove self (409).
    with SessionLocal() as db:
        fac1_role_id = (
            db.query(ClubRole.id)
            .filter(ClubRole.club_id == uuid.UUID(club_id), ClubRole.user_id == ids["fac1"], ClubRole.removed_at.is_(None))
            .scalar()
        )
    assert client.delete(f"/api/v1/manage/clubs/{club_id}/roles/{fac1_role_id}", headers=headers["fac1"]).status_code == 409

    # Handover flow: initiate -> target cannot cancel -> initiator cannot accept -> cancel -> re-initiate -> target accepts.
    ho1 = client.post(
        f"/api/v1/manage/clubs/{club_id}/handovers",
        headers=headers["fac1"],
        json={"to_user_id": str(ids["fac1_b"]), "note": "Moving to another lab"},
    )
    assert ho1.status_code == 201
    ho1_id = ho1.json()["id"]
    assert len(client.get("/api/v1/manage/clubs/handovers/incoming", headers=headers["fac1_b"]).json()) == 1
    assert client.post(f"/api/v1/manage/clubs/{club_id}/handovers/{ho1_id}/cancel", headers=headers["fac1_b"], json={}).status_code == 403
    assert client.post(f"/api/v1/manage/clubs/{club_id}/handovers/{ho1_id}/respond", headers=headers["fac1"], json={"decision": "accepted"}).status_code == 403
    assert client.post(f"/api/v1/manage/clubs/{club_id}/handovers/{ho1_id}/cancel", headers=headers["fac1"], json={}).json()["status"] == "cancelled"

    ho2 = client.post(
        f"/api/v1/manage/clubs/{club_id}/handovers",
        headers=headers["fac1"],
        json={"to_user_id": str(ids["fac1_b"])},
    )
    assert ho2.status_code == 201
    ho2_id = ho2.json()["id"]
    acc = client.post(
        f"/api/v1/manage/clubs/{club_id}/handovers/{ho2_id}/respond",
        headers=headers["fac1_b"],
        json={"decision": "accepted"},
    )
    assert acc.status_code == 200 and acc.json()["status"] == "accepted"

    # fac1_b is now faculty_coordinator and fac1 was soft-removed.
    assert client.get("/api/v1/clubs/my/memberships", headers=headers["fac1_b"]).json()[0]["role"] == "faculty_coordinator"
    assert client.get("/api/v1/clubs/my/memberships", headers=headers["fac1"]).json() == []

    with SessionLocal() as db:
        assert db.query(Notification).filter(Notification.user_id == ids["stu_app"]).count() >= 1
        assert db.query(AuditLog).filter(AuditLog.action == "club.handover_responded").count() == 1


@pytest.mark.skipif(
    not (PG_MIG_URL and PG_APP_URL),
    reason="Set TEST_STAGE2B_MIGRATION_URL and TEST_STAGE2B_APP_URL for isolated PG founder recovery tests.",
)
def test_founder_recovery_reassign_under_restricted_postgres_rls():
    admin_eng = create_engine(PG_MIG_URL, future=True)
    app_eng = create_engine(PG_APP_URL, future=True)
    AdminSession = sessionmaker(bind=admin_eng, future=True)
    AppSession = sessionmaker(bind=app_eng, future=True)

    def override_get_db():
        db = AppSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    tag = uuid.uuid4().hex[:8]

    try:
        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            c1 = College(name=f"FRA {tag}", slug=f"fra-{tag}", timezone="Asia/Kolkata")
            db.add(c1)
            db.flush()
            pw = hash_password("TestPass#123")
            now = datetime.now(UTC)
            founder = User(college_id=None, email=f"fr.{tag}@campusline.app", password_hash=pw, role="founder", status="active", name="Founder", email_verified_at=now)
            fac_old = User(college_id=c1.id, email=f"fo.{tag}@fra.edu", password_hash=pw, role="faculty", status="active", name="Old", email_verified_at=now)
            fac_new = User(college_id=c1.id, email=f"fn.{tag}@fra.edu", password_hash=pw, role="faculty", status="active", name="New", email_verified_at=now)
            stu = User(college_id=c1.id, email=f"st.{tag}@fra.edu", password_hash=pw, role="student", status="active", name="Stu", email_verified_at=now)
            db.add_all([founder, fac_old, fac_new, stu])
            db.flush()
            club = Club(college_id=c1.id, name=f"FRClub {tag}", slug=f"frclub-{tag}", category="Tech", created_by_user_id=fac_old.id)
            db.add(club)
            db.flush()
            db.add(ClubRole(college_id=c1.id, club_id=club.id, user_id=fac_old.id, role="faculty_coordinator"))
            db.add(ClubApplication(college_id=c1.id, club_id=club.id, user_id=stu.id, answers_json={"why": "secret"}))
            h_founder = _auth(db, founder)
            h_stu = _auth(db, stu)
            db.commit()
            club_id, fac_old_id, fac_new_id, founder_id = club.id, fac_old.id, fac_new.id, founder.id

        with TestClient(app) as client:
            # Non-founder blocked (403).
            assert (
                client.post(
                    f"/api/v1/founder/clubs/{club_id}/reassign-coordinator",
                    headers=h_stu,
                    json={"new_faculty_user_id": str(fac_new_id), "reason": "Unauthorized attempt"},
                ).status_code
                == 403
            )
            # Active founder reassigns coordinator under restricted campusline_app RLS.
            resp = client.post(
                f"/api/v1/founder/clubs/{club_id}/reassign-coordinator",
                headers=h_founder,
                json={
                    "new_faculty_user_id": str(fac_new_id),
                    "remove_existing_user_id": str(fac_old_id),
                    "reason": "Previous coordinator unreachable for semester",
                },
            )
            assert resp.status_code == 200, resp.text
            data = resp.json()
            assert data["club_id"] == str(club_id)
            assert data["appointed_role_id"]
            assert data["removed_role_id"]

        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            new_row = db.query(ClubRole).filter(ClubRole.id == uuid.UUID(data["appointed_role_id"])).one()
            old_row = db.query(ClubRole).filter(ClubRole.id == uuid.UUID(data["removed_role_id"])).one()
            assert new_row.appointed_by_founder_id == founder_id
            assert old_row.removed_by_founder_id == founder_id
            assert old_row.removed_at is not None
            assert db.execute(text("SELECT rolbypassrls FROM pg_roles WHERE rolname = 'campusline_app'")).scalar() is False
    finally:
        app.dependency_overrides.pop(get_db, None)
        admin_eng.dispose()
        app_eng.dispose()
