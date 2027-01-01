"""Tests for College Administrator & Faculty dashboard requirements:
- Auto-slug & single Open Club Forum on club creation (invitation-only joining_mode='application')
- Open Club Forum strictly student-only (hidden/404 for faculty & college_admin, incl. RLS)
- Administrator Coordination Forum (college_admin + active faculty_coordinator only)
- Flexible College Admin calendar CRUD (isolated from published student events)
- Wallet blocked (403) for faculty & college_admin; registration counts only on analytics/overview
- Admin profile hides/ignores internships
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient

from app.core.database import SessionLocal, set_rls_context
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import College, CollegeAdminAppointment, User
from app.models.stage2 import ClubRole
from app.models.stage3 import Event
from app.models.stage4 import AdminCalendarEntry, Forum

client = TestClient(app)


def _login(email: str, password: str = "StrongPass!123") -> dict[str, str]:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _seed_workspace():
    u = uuid.uuid4().hex[:8]
    db = SessionLocal()
    try:
        set_rls_context(db, is_system=True)
        col = College(name=f"Workspace College {u}", slug=f"ws-{u}", city="Chennai", is_active=True)
        db.add(col)
        db.flush()

        pw = hash_password("StrongPass!123")
        adm = User(college_id=col.id, email=f"adm-{u}@ws.edu", password_hash=pw, role="college_admin", status="active", name="Admin", is_college_admin=True)
        coord = User(college_id=col.id, email=f"coord-{u}@ws.edu", password_hash=pw, role="faculty", status="active", name="Coord Fac")
        plain_fac = User(college_id=col.id, email=f"fac-{u}@ws.edu", password_hash=pw, role="faculty", status="active", name="Plain Fac")
        advisor = User(college_id=col.id, email=f"adv-{u}@ws.edu", password_hash=pw, role="faculty", status="active", name="Advisor Fac")
        stu = User(college_id=col.id, email=f"stu-{u}@ws.edu", password_hash=pw, role="student", status="active", name="Student One")
        db.add_all([adm, coord, plain_fac, advisor, stu])
        db.flush()
        db.add(
            CollegeAdminAppointment(
                college_id=col.id,
                user_id=adm.id,
                position="primary_college_admin",
                status="active",
                appointed_by_user_id=adm.id,
            )
        )
        db.commit()
        return {
            "college_id": col.id,
            "adm_email": adm.email,
            "coord_email": coord.email,
            "coord_id": coord.id,
            "plain_fac_email": plain_fac.email,
            "advisor_email": advisor.email,
            "advisor_id": advisor.id,
            "stu_email": stu.email,
            "stu_id": stu.id,
        }
    finally:
        db.close()


def test_admin_workspace_clubs_forums_calendar_wallet_and_privacy():
    ids = _seed_workspace()
    adm_h = _login(ids["adm_email"])
    coord_h = _login(ids["coord_email"])
    plain_h = _login(ids["plain_fac_email"])
    adv_h = _login(ids["advisor_email"])
    stu_h = _login(ids["stu_email"])

    # 1. Club creation: NO manual slug needed, auto-slug generated, invitation-only mode, single Open Club Forum created
    c1 = client.post(
        "/api/v1/manage/clubs",
        headers=adm_h,
        json={
            "name": "AI & Systems Club",
            "category": "Technical",
            "description": "Builders",
            "faculty_coordinator_ids": [str(ids["coord_id"])],
        },
    )
    assert c1.status_code == 201, c1.text
    club_id = c1.json()["id"]
    assert c1.json()["slug"] == "ai-systems-club"
    assert c1.json()["joining_mode"] == "application"
    assert c1.json()["approval_status"] == "pending_approval"

    # Second club with identical name gets unique auto-generated slug
    c2 = client.post(
        "/api/v1/manage/clubs",
        headers=adm_h,
        json={
            "name": "AI & Systems Club",
            "category": "Technical",
            "faculty_coordinator_ids": [str(ids["coord_id"])],
        },
    )
    assert c2.status_code == 201, c2.text
    assert c2.json()["slug"] == "ai-systems-club-2"

    # Ordinary faculty & students cannot create clubs (403)
    assert client.post("/api/v1/manage/clubs", headers=plain_h, json={"name": "Nope Club"}).status_code == 403
    assert client.post("/api/v1/manage/clubs", headers=stu_h, json={"name": "Nope Club"}).status_code == 403

    # 2. Open Club Forum uniqueness + STRICT student-only access (hidden from faculty & college_admin!)
    stu_forums = client.get(f"/api/v1/forums?club_id={club_id}", headers=stu_h).json()
    open_forums = [f for f in stu_forums if f["forum_type"] == "general" and f["visibility"] == "public"]
    assert len(open_forums) == 1
    open_fid = open_forums[0]["id"]

    # Faculty & College Admin CANNOT discover, view, join, or post in the Open Club Forum
    for staff_h in (adm_h, plain_h, coord_h):
        staff_list = client.get(f"/api/v1/forums?club_id={club_id}", headers=staff_h).json()
        assert all(f["id"] != open_fid for f in staff_list)
        assert client.get(f"/api/v1/forums/{open_fid}/messages", headers=staff_h).status_code == 404
        assert client.post(f"/api/v1/forums/{open_fid}/join", headers=staff_h).status_code == 404
        assert client.post(f"/api/v1/forums/{open_fid}/messages", headers=staff_h, json={"body": "nope"}).status_code == 404

    # Eligible student CAN join, read & post WITHOUT being a club member (and gains NO ClubRole!)
    assert client.post(f"/api/v1/forums/{open_fid}/join", headers=stu_h).status_code == 200
    assert client.post(f"/api/v1/forums/{open_fid}/messages", headers=stu_h, json={"body": "Hi everyone!"}).status_code == 201
    assert len(client.get(f"/api/v1/forums/{open_fid}/messages", headers=stu_h).json()) == 1
    assert client.get("/api/v1/clubs/my/memberships", headers=stu_h).json() == []

    # Verify PostgreSQL RESTRICTIVE RLS blocks staff from reading Open Club Forum directly
    db = SessionLocal()
    try:
        set_rls_context(db, college_id=ids["college_id"], current_user_id=ids["coord_id"], current_user_role="faculty")
        assert db.query(Forum).filter(Forum.id == uuid.UUID(open_fid)).first() is None
    finally:
        db.close()

    # 3. Administrator Coordination Forum: college_admin + active faculty_coordinator ONLY
    adm_forum = client.get("/api/v1/forums/college-faculty", headers=adm_h)
    assert adm_forum.status_code == 200
    assert adm_forum.json()["name"] == "Administrator Coordination Forum"
    # Plain faculty & students CANNOT access Administrator Coordination Forum
    assert client.get("/api/v1/forums/college-faculty", headers=plain_h).status_code == 403
    assert client.get("/api/v1/forums/college-faculty", headers=coord_h).status_code == 403
    assert client.get("/api/v1/forums/college-faculty", headers=stu_h).status_code == 403

    # Appoint advisor only -> still NOT allowed into Administrator Coordination Forum
    adv_inv = client.post(
        f"/api/v1/manage/clubs/{club_id}/invitations",
        headers=adm_h,
        json={"to_user_id": str(ids["advisor_id"]), "role": "faculty_advisor"},
    )
    assert adv_inv.status_code == 201, adv_inv.text
    assert client.post(f"/api/v1/clubs/invitations/{adv_inv.json()['id']}/respond", headers=adv_h, json={"decision": "accepted"}).status_code == 200
    assert client.get("/api/v1/forums/college-faculty", headers=adv_h).status_code == 403

    # Pending faculty_coordinator invitation created at club creation grants NO access; after accept, gains access!
    coord_invs = client.get("/api/v1/clubs/my/invitations", headers=coord_h).json()
    coord_inv = next(inv for inv in coord_invs if inv["club_id"] == club_id and inv["role"] == "faculty_coordinator")
    assert client.get("/api/v1/forums/college-faculty", headers=coord_h).status_code == 403
    assert client.post(f"/api/v1/clubs/invitations/{coord_inv['id']}/respond", headers=coord_h, json={"decision": "accepted"}).status_code == 200
    assert client.get("/api/v1/forums/college-faculty", headers=coord_h).status_code == 200
    # Creating a second Open Club Forum returns 409 Conflict (when attempted by active faculty coordinator)
    dup_open = client.post(
        "/api/v1/forums",
        headers=coord_h,
        json={"club_id": club_id, "name": "Duplicate Open", "visibility": "public"},
    )
    assert dup_open.status_code == 409

    # Revoking faculty_coordinator removes them from Administrator Coordination Forum immediately
    db = SessionLocal()
    try:
        set_rls_context(db, is_system=True)
        role_row = db.query(ClubRole).filter(ClubRole.club_id == uuid.UUID(club_id), ClubRole.user_id == ids["coord_id"]).one()
        role_id = role_row.id
    finally:
        db.close()
    # Sole active faculty_coordinator cannot be removed until a second coordinator accepts (409)
    assert client.delete(f"/api/v1/manage/clubs/{club_id}/roles/{role_id}", headers=adm_h).status_code == 409
    backup_inv = client.post(
        f"/api/v1/manage/clubs/{club_id}/invitations",
        headers=adm_h,
        json={"to_user_id": str(ids["advisor_id"]), "role": "faculty_coordinator"},
    )
    assert backup_inv.status_code == 201, backup_inv.text
    assert client.post(f"/api/v1/clubs/invitations/{backup_inv.json()['id']}/respond", headers=adv_h, json={"decision": "accepted"}).status_code == 200
    assert client.delete(f"/api/v1/manage/clubs/{club_id}/roles/{role_id}", headers=adm_h).status_code == 200
    assert client.get("/api/v1/forums/college-faculty", headers=coord_h).status_code == 403

    # 4. Wallet strictly blocked (403) for faculty & college_admin; works for students
    for staff_h in (adm_h, plain_h, coord_h):
        assert client.get("/api/v1/wallet/tickets", headers=staff_h).status_code == 403
        assert client.get("/api/v1/wallet/transactions", headers=staff_h).status_code == 403
        assert client.get("/api/v1/wallet/my-registrations", headers=staff_h).status_code == 403
    assert client.get("/api/v1/wallet/tickets", headers=stu_h).status_code == 200

    # 5. Event creation, registration overview (counts only — NO amounts), and deletion
    now = datetime.now(UTC)
    ev = client.post(
        "/api/v1/events",
        headers=adm_h,
        json={
            "club_id": club_id,
            "title": "Paid Summit",
            "venue": "Main Auditorium",
            "start_at": (now + timedelta(days=2)).isoformat(),
            "end_at": (now + timedelta(days=2, hours=3)).isoformat(),
            "capacity": 50,
            "price_paise": 15000,
            "is_published": True,
        },
    )
    assert ev.status_code == 201, ev.text
    ev_id = ev.json()["id"]
    ov = client.get("/api/v1/events/admin/overview", headers=adm_h)
    assert ov.status_code == 200
    row = next(r for r in ov.json() if r["id"] == ev_id)
    assert row["is_paid"] is True
    assert "amount_collected_paise" not in row
    assert "price_paise" not in row

    an = client.get(f"/api/v1/events/{ev_id}/analytics", headers=adm_h).json()
    assert an["is_paid"] is True
    assert "amount_collected_paise" not in an
    assert "refunded_amount_paise" not in an

    # 5b. QR scanning blocked for college_admin (even with read-only attendance visibility)
    #     and allowed for authorised coordinator; duplicate scan rejected; overview & analytics exact.
    qr_ev = client.post(
        "/api/v1/events",
        headers=adm_h,
        json={
            "club_id": club_id,
            "title": "QR Check-In Audit Event",
            "venue": "Lab 101",
            "start_at": (now + timedelta(days=4)).isoformat(),
            "end_at": (now + timedelta(days=4, hours=2)).isoformat(),
            "capacity": 2,
            "price_paise": 0,
            "is_published": True,
        },
    )
    assert qr_ev.status_code == 201, qr_ev.text
    qr_ev_id = qr_ev.json()["id"]

    stu_reg = client.post(f"/api/v1/events/{qr_ev_id}/register", headers=stu_h, json={"answers": {}})
    assert stu_reg.status_code == 201, stu_reg.text
    stu_reg_id = stu_reg.json()["id"]
    tickets = client.get("/api/v1/wallet/tickets", headers=stu_h).json()
    my_ticket = next(t for t in tickets if t["event_id"] == qr_ev_id)
    assert my_ticket["qr_payload"].startswith("cl1.")

    # College Administrator, revoked coordinator, AND unassigned coordinator CANNOT scan by default
    assert client.post(f"/api/v1/events/{qr_ev_id}/attendance/sessions", headers=adm_h, json={"name": "Blocked"}).status_code == 403
    assert client.post(f"/api/v1/events/{qr_ev_id}/attendance/sessions", headers=coord_h, json={"name": "Revoked"}).status_code == 403
    assert client.post(f"/api/v1/events/{qr_ev_id}/attendance/sessions", headers=adv_h, json={"name": "Default Blocked"}).status_code == 403

    # Explicitly assign adv_h as QR scanner for this event, then open session and scan ticket; duplicate scan rejected (409)
    adv_uid = client.get("/api/v1/auth/me", headers=adv_h).json()["id"]
    assign_adv = client.post(f"/api/v1/events/{qr_ev_id}/scanners", headers=adv_h, json={"user_id": adv_uid})
    assert assign_adv.status_code == 201, assign_adv.text
    sess = client.post(f"/api/v1/events/{qr_ev_id}/attendance/sessions", headers=adv_h, json={"name": "Gate 1"})
    assert sess.status_code == 201, sess.text
    sess_id = sess.json()["id"]
    scan1 = client.post(
        f"/api/v1/events/{qr_ev_id}/attendance/scan",
        headers=adv_h,
        json={"session_id": sess_id, "qr_payload": my_ticket["qr_payload"]},
    )
    assert scan1.status_code == 201, scan1.text
    scan_dup = client.post(
        f"/api/v1/events/{qr_ev_id}/attendance/scan",
        headers=adv_h,
        json={"session_id": sess_id, "qr_payload": my_ticket["qr_payload"]},
    )
    assert scan_dup.status_code == 409

    # College Administrator blocked from ALL mutating/scanner QR endpoints
    assert client.post(f"/api/v1/events/{qr_ev_id}/attendance/scan", headers=adm_h, json={"session_id": sess_id, "qr_payload": my_ticket["qr_payload"]}).status_code == 403
    assert client.post(f"/api/v1/events/{qr_ev_id}/attendance/manual", headers=adm_h, json={"session_id": sess_id, "registration_id": stu_reg_id}).status_code == 403
    assert client.patch(f"/api/v1/events/{qr_ev_id}/attendance/sessions/{sess_id}/close", headers=adm_h).status_code == 403
    assert client.get(f"/api/v1/events/{qr_ev_id}/registrations/{stu_reg_id}/student-id-image", headers=adm_h).status_code == 403

    # College Administrator KEEPS read-only attendance sessions & exact breakdown counts
    assert client.get(f"/api/v1/events/{qr_ev_id}/attendance/sessions", headers=adm_h).status_code == 200
    qr_ov = next(r for r in client.get("/api/v1/events/admin/overview", headers=adm_h).json() if r["id"] == qr_ev_id)
    assert qr_ov["capacity"] == 2
    assert qr_ov["confirmed_registrations"] == 1
    assert qr_ov["attended_count"] == 1
    assert qr_ov["pending_payment_registrations"] == 0
    assert qr_ov["waitlist_offered_registrations"] == 0
    assert qr_ov["waitlisted_registrations"] == 0
    assert qr_ov["total_registration_records"] == 1
    qr_an = client.get(f"/api/v1/events/{qr_ev_id}/analytics", headers=adm_h).json()
    assert qr_an["confirmed_registrations"] == 1
    assert qr_an["attended_count"] == 1
    assert qr_an["total_registration_records"] == 1

    assert client.delete(f"/api/v1/events/{ev_id}", headers=adm_h).status_code == 200

    # 6. Flexible College Admin personal calendar (CRUD, strictly isolated from published events)
    entry = client.post(
        "/api/v1/admin/calendar",
        headers=adm_h,
        json={
            "title": "Accreditation Prep Meeting",
            "description": "Review NAAC docs",
            "location": "Board Room",
            "category": "meeting",
            "start_at": (now + timedelta(days=3)).isoformat(),
            "end_at": (now + timedelta(days=3, hours=1)).isoformat(),
        },
    )
    assert entry.status_code == 201, entry.text
    eid = entry.json()["id"]
    assert client.get("/api/v1/admin/calendar", headers=plain_h).status_code == 403
    assert client.get("/api/v1/admin/calendar", headers=stu_h).status_code == 403
    # Entry is NOT published in student events list!
    stu_events = client.get("/api/v1/events", headers=stu_h).json()
    assert all(e["title"] != "Accreditation Prep Meeting" for e in stu_events)
    assert client.patch(f"/api/v1/admin/calendar/{eid}", headers=adm_h, json={"location": "Room 302"}).json()["location"] == "Room 302"
    assert client.delete(f"/api/v1/admin/calendar/{eid}", headers=adm_h).status_code == 200

    db = SessionLocal()
    try:
        set_rls_context(db, is_system=True)
        assert db.query(AdminCalendarEntry).filter(AdminCalendarEntry.id == uuid.UUID(eid)).first() is None
        assert db.query(Event).filter(Event.title == "Accreditation Prep Meeting").first() is None
    finally:
        db.close()

    # 7. Admin profile ignores internships while student profile preserves them
    assert client.put("/api/v1/profile/me", headers=adm_h, json={"headline": "Dean", "internships": ["Should be ignored"]}).status_code == 200
    assert client.get("/api/v1/profile/me", headers=adm_h).json()["internships"] == []
    assert client.put("/api/v1/profile/me", headers=stu_h, json={"headline": "CS Student", "internships": ["Acme Intern"]}).status_code == 200
    assert client.get("/api/v1/profile/me", headers=stu_h).json()["internships"] == ["Acme Intern"]
