"""Tests for notification preferences, mark-all-read, 24h event reminder worker, and founder domain/report actions."""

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
from app.models.stage1 import College, CollegeDomain, Notification, User, UserSession
from app.models.stage2 import Club, ClubRole
from app.models.stage3 import Event, EventRegistration
from app.models.stage4 import NotificationPreference
from app.worker import send_upcoming_event_reminders

PG_MIG_URL = os.getenv("TEST_STAGE4_MIGRATION_URL") or os.getenv("TEST_STAGE3_MIGRATION_URL") or os.getenv("TEST_STAGE2B_MIGRATION_URL")
PG_APP_URL = os.getenv("TEST_STAGE4_APP_URL") or os.getenv("TEST_STAGE3_APP_URL") or os.getenv("TEST_STAGE2B_APP_URL")


def _auth(db, user: User) -> dict[str, str]:
    sess = UserSession(
        user_id=user.id,
        refresh_token_hash=uuid.uuid4().hex + uuid.uuid4().hex,
        expires_at=datetime.now(UTC) + timedelta(days=7),
    )
    db.add(sess)
    db.flush()
    token, _ = create_access_token(
        user_id=user.id, session_id=sess.id, role=user.role, college_id=user.college_id, status=user.status
    )
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture()
def env_ctx():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool, future=True)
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
        c1 = College(name="Alpha P", slug="alpha-p", timezone="Asia/Kolkata")
        db.add(c1)
        db.flush()
        dom = CollegeDomain(college_id=c1.id, domain="alpha-p.edu", is_active=True)
        db.add(dom)
        pw = hash_password("TestPass#123")
        now = datetime.now(UTC)

        founder = User(college_id=None, email="founder@campusline.test", password_hash=pw, role="founder", status="active", name="Founder", email_verified_at=now)
        fac = User(college_id=c1.id, email="fac@alpha-p.edu", password_hash=pw, role="faculty_mgmt", status="active", name="Fac", email_verified_at=now)
        s1 = User(college_id=c1.id, email="s1@alpha-p.edu", password_hash=pw, role="student", status="active", name="S1", email_verified_at=now)
        s2 = User(college_id=c1.id, email="s2@alpha-p.edu", password_hash=pw, role="student", status="active", name="S2", email_verified_at=now)
        db.add_all([founder, fac, s1, s2])
        db.flush()

        club = Club(college_id=c1.id, name="Polish Club", slug="polish-club", category="Tech", created_by_user_id=fac.id)
        db.add(club)
        db.flush()
        db.add(ClubRole(college_id=c1.id, club_id=club.id, user_id=fac.id, role="faculty_coordinator"))

        ev = Event(
            college_id=c1.id,
            club_id=club.id,
            title="Tomorrow Keynote",
            venue="Auditorium",
            start_at=now + timedelta(hours=6),
            end_at=now + timedelta(hours=8),
            capacity=50,
            created_by_user_id=fac.id,
        )
        db.add(ev)
        db.flush()
        db.add_all([
            EventRegistration(college_id=c1.id, event_id=ev.id, user_id=s1.id, status="confirmed", amount_paise=0),
            EventRegistration(college_id=c1.id, event_id=ev.id, user_id=s2.id, status="confirmed", amount_paise=0),
        ])
        db.commit()
        ctx = {
            "SessionLocal": SessionLocal,
            "dom_id": str(dom.id),
            "s1": s1,
            "s2": s2,
            "hdr_founder": _auth(db, founder),
            "hdr_s1": _auth(db, s1),
            "hdr_s2": _auth(db, s2),
        }
        db.commit()

    yield TestClient(app), ctx
    app.dependency_overrides.clear()
    engine.dispose()


def test_notification_preferences_read_all_and_reminder_worker(env_ctx, monkeypatch):
    client, ctx = env_ctx
    emailed: list[str] = []
    monkeypatch.setattr(
        "app.services.email_service.send_email",
        lambda **kwargs: emailed.append(kwargs["to_email"]),
    )

    # Default prefs are all True
    p = client.get("/api/v1/notifications/preferences", headers=ctx["hdr_s1"])
    assert p.status_code == 200 and p.json()["event_reminders_enabled"] is True

    # Opt s2 out of event reminders
    upd = client.put(
        "/api/v1/notifications/preferences",
        headers=ctx["hdr_s2"],
        json={
            "in_app_enabled": True,
            "email_enabled": False,
            "event_reminders_enabled": False,
            "club_updates_enabled": True,
            "forum_mentions_enabled": True,
        },
    )
    assert upd.status_code == 200 and upd.json()["event_reminders_enabled"] is False

    # Worker sends reminder ONLY to s1, and running twice deduplicates
    with ctx["SessionLocal"]() as db:
        first = send_upcoming_event_reminders(db)
        second = send_upcoming_event_reminders(db)
    assert first == 1 and second == 0
    assert emailed == ["s1@alpha-p.edu"]

    s1_notes = client.get("/api/v1/notifications", headers=ctx["hdr_s1"]).json()
    assert len(s1_notes) == 1 and s1_notes[0]["category"] == "event_reminder"
    assert client.get("/api/v1/notifications", headers=ctx["hdr_s2"]).json() == []

    # Mark all read
    mr = client.post("/api/v1/notifications/read-all", headers=ctx["hdr_s1"])
    assert mr.status_code == 200 and mr.json()["marked_read"] == 1
    assert client.get("/api/v1/notifications", headers=ctx["hdr_s1"]).json()[0]["read_at"] is not None

    # Founder domain toggle works end-to-end
    t_off = client.patch(f"/api/v1/founder/domains/{ctx['dom_id']}", headers=ctx["hdr_founder"], json={"is_active": False})
    assert t_off.status_code == 200 and t_off.json()["is_active"] is False
    t_on = client.patch(f"/api/v1/founder/domains/{ctx['dom_id']}", headers=ctx["hdr_founder"], json={"is_active": True})
    assert t_on.status_code == 200 and t_on.json()["is_active"] is True

    # Report -> founder dismiss
    rep = client.post("/api/v1/reports", headers=ctx["hdr_s1"], json={"target_user_id": str(ctx["s2"].id), "reason": "Test report"})
    assert rep.status_code == 201
    rep_id = rep.json()["id"]
    dis = client.post(
        f"/api/v1/founder/reports/{rep_id}/resolve",
        headers=ctx["hdr_founder"],
        json={"status": "dismissed", "resolution_note": "False alarm"},
    )
    assert dis.status_code == 200 and dis.json()["status"] == "dismissed"


@pytest.mark.skipif(not (PG_MIG_URL and PG_APP_URL), reason="Isolated PostgreSQL env vars not configured")
def test_notification_preferences_rls_postgres():
    assert PG_MIG_URL and PG_APP_URL
    mig_eng = create_engine(PG_MIG_URL, future=True)
    app_eng = create_engine(PG_APP_URL, future=True)
    MigSession = sessionmaker(bind=mig_eng, autoflush=False, autocommit=False)
    AppSession = sessionmaker(bind=app_eng, autoflush=False, autocommit=False)

    with MigSession() as db:
        set_rls_context(db, is_system=True)
        c1 = College(name="NP Alpha", slug=f"np-a-{uuid.uuid4().hex[:6]}", timezone="Asia/Kolkata")
        db.add(c1)
        db.flush()
        now = datetime.now(UTC)
        u1 = User(college_id=c1.id, email=f"u1-{uuid.uuid4().hex[:6]}@np.edu", password_hash="x", role="student", status="active", name="U1", email_verified_at=now)
        u2 = User(college_id=c1.id, email=f"u2-{uuid.uuid4().hex[:6]}@np.edu", password_hash="x", role="student", status="active", name="U2", email_verified_at=now)
        db.add_all([u1, u2])
        db.flush()
        db.add(NotificationPreference(user_id=u1.id, college_id=c1.id, event_reminders_enabled=False))
        db.add(Notification(college_id=c1.id, user_id=u1.id, category="info", title="t", body="b"))
        db.commit()
        u1_id, u2_id = u1.id, u2.id

    with AppSession() as db:
        assert db.execute(text("SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user")).scalar() is False
        set_rls_context(db, current_user_id=u1_id)
        assert db.query(NotificationPreference).filter(NotificationPreference.user_id == u1_id).first() is not None
        set_rls_context(db, current_user_id=u2_id)
        assert db.query(NotificationPreference).filter(NotificationPreference.user_id == u1_id).first() is None
        db.rollback()

    mig_eng.dispose()
    app_eng.dispose()
