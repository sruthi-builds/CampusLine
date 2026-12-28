"""Compact, idempotent, reversible, development-only SNUC demo seed for CampusLine (schema 0016).

Usage (from C:\\dev\\CampusLine\\backend):
    $env:CAMPUSLINE_DEMO_PASSWORD = "<strong-local-demo-password>"
    .venv\\Scripts\\python.exe -m app.demo_seed_snuc cleanup   # removes only manifest-tracked demo rows
    .venv\\Scripts\\python.exe -m app.demo_seed_snuc seed      # seeds compact 1-per-feature dataset
    .venv\\Scripts\\python.exe -m app.demo_seed_snuc status    # prints tracked manifest counts

Safety guarantees:
- Refuses to execute unless APP_ENV is local development/dev/local/test.
- Refuses to execute against `lifelens` or any host outside 127.0.0.1/localhost.
- Reads demo password strictly from CAMPUSLINE_DEMO_PASSWORD (never hardcoded, printed, or committed).
- Never creates or appoints any `college_admin` account; enforces exactly one active College Admin.
- Never modifies real users, the real Primary College Admin, appointments, non-club forums, real notifications, or real audit history.
- Marks all synthetic payments as provider='demo_test' with 'pay_demo_' IDs (no real Razorpay, email, or push).
- Keeps Open Club Forums strictly student-only.
- Tracks every created UUID in gitignored `.demo_seed_manifest.json`; `cleanup` deletes ONLY tracked IDs.
"""

from __future__ import annotations

import argparse
import json
import os
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import Settings, get_settings
from app.core.database import set_rls_context
from app.core.security import hash_password
from app.models.stage1 import (
    AuditLog,
    College,
    CollegeAdminAppointment,
    CollegeDomain,
    FacultyProfile,
    Notification,
    StudentProfile,
    User,
)
from app.models.stage2 import (
    Club,
    ClubApplication,
    ClubFollow,
    ClubRole,
    ClubRoleInvitation,
    ClubTeam,
    ClubTeamMember,
)
from app.models.stage3 import (
    AttendanceRecord,
    AttendanceRejection,
    AttendanceSession,
    Event,
    EventBookmark,
    EventRegistration,
    EventScanner,
    EventTeam,
    EventTeamMember,
    PaymentOrder,
    QrTicket,
    WaitlistOffer,
)
from app.models.stage4 import (
    AdminCalendarEntry,
    ChatMessage,
    ChatReadCursor,
    DmRequest,
    DmThread,
    ExtendedProfile,
    Fest,
    FestPass,
    FestPassPurchase,
    FestSubEvent,
    Forum,
    ForumMember,
    TeammatePost,
    TeammateRequest,
    UserBlock,
)
from app.services.qr_signing import sign_ticket_payload

MANIFEST_PATH = Path(__file__).resolve().parent.parent / ".demo_seed_manifest.json"
DEMO_TAG = "snuc_demo_seed_v1"
REAL_ADMIN_EMAIL = "sruthi25110218@snuchennai.edu.in"

# Reverse FK dependency deletion order (children first, parents last; never touches college_admin_appointments)
CLEANUP_ORDER: tuple[tuple[str, str], ...] = (
    ("notifications", "id"),
    ("audit_logs", "id"),
    ("chat_read_cursors", "scope_id"),
    ("chat_messages", "id"),
    ("dm_requests", "id"),
    ("dm_threads", "id"),
    ("user_blocks", "blocker_user_id"),
    ("forum_members", "forum_id"),
    ("forums", "id"),
    ("teammate_requests", "id"),
    ("teammate_posts", "id"),
    ("admin_calendar_entries", "id"),
    ("fest_pass_purchases", "id"),
    ("fest_sub_events", "fest_id"),
    ("fest_passes", "id"),
    ("fests", "id"),
    ("event_scanners", "id"),
    ("attendance_rejections", "id"),
    ("attendance_records", "id"),
    ("attendance_sessions", "id"),
    ("qr_tickets", "id"),
    ("waitlist_offers", "id"),
    ("payment_orders", "id"),
    ("event_registrations", "id"),
    ("event_team_members", "team_id"),
    ("event_teams", "id"),
    ("event_bookmarks", "event_id"),
    ("events", "id"),
    ("club_team_members", "team_id"),
    ("club_teams", "id"),
    ("club_applications", "id"),
    ("club_follows", "club_id"),
    ("club_role_invitations", "id"),
    ("club_roles", "id"),
    ("clubs", "id"),
    ("extended_profiles", "user_id"),
    ("student_profiles", "user_id"),
    ("faculty_profiles", "user_id"),
    ("users", "id"),
)


def _assert_safe_target(settings: Settings, db_url: str, *, require_password: bool) -> str | None:
    if not settings.is_local_dev:
        raise RuntimeError(f"Refusing to run demo_seed_snuc when APP_ENV={settings.app_env!r}.")
    parsed = make_url(db_url)
    db_name = (parsed.database or "").strip().lower()
    if db_name == "lifelens":
        raise RuntimeError("SAFETY ABORT: refusing to access 'lifelens'.")
    if parsed.host not in ("127.0.0.1", "localhost"):
        raise RuntimeError(f"SAFETY ABORT: non-local host {parsed.host!r}.")
    if require_password:
        pw = os.environ.get("CAMPUSLINE_DEMO_PASSWORD", "")
        if len(pw) < 10:
            raise RuntimeError(
                "CAMPUSLINE_DEMO_PASSWORD must be set (min 10 chars) in your local PowerShell before running `seed`."
            )
        return pw
    return None


def _load_manifest() -> dict[str, list[str]]:
    if not MANIFEST_PATH.exists():
        return {"tag": [DEMO_TAG]}
    return json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))


def _save_manifest(manifest: dict[str, list[str]]) -> None:
    manifest["tag"] = [DEMO_TAG]
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2, sort_keys=True), encoding="utf-8")


def _track(manifest: dict[str, list[str]], bucket: str, obj_id: object) -> None:
    s_id = str(obj_id)
    arr = manifest.setdefault(bucket, [])
    if s_id not in arr:
        arr.append(s_id)


def _audit(
    db: Session,
    manifest: dict[str, list[str]],
    *,
    college_id: uuid.UUID,
    actor_id: uuid.UUID | None,
    action: str,
    entity_type: str,
    entity_id: uuid.UUID,
    meta: dict | None = None,
) -> None:
    row = AuditLog(
        college_id=college_id,
        actor_user_id=actor_id,
        action=action,
        entity_type=entity_type,
        entity_id=str(entity_id),
        metadata_json={"demo_seed": DEMO_TAG, **(meta or {})},
    )
    db.add(row)
    db.flush()
    _track(manifest, "audit_logs", row.id)


def _notify(
    db: Session,
    manifest: dict[str, list[str]],
    *,
    user_id: uuid.UUID,
    college_id: uuid.UUID,
    category: str,
    title: str,
    body: str,
    data: dict | None = None,
    read: bool = False,
) -> None:
    existing = (
        db.query(Notification)
        .filter(Notification.user_id == user_id, Notification.category == category, Notification.title == title)
        .first()
    )
    if existing is not None:
        return
    n = Notification(
        user_id=user_id,
        college_id=college_id,
        category=category,
        title=title,
        body=body,
        data_json={"demo_seed": DEMO_TAG, **(data or {})},
        read_at=datetime.now(UTC) if read else None,
    )
    db.add(n)
    db.flush()
    _track(manifest, "notifications", n.id)


def _get_or_create_user(
    db: Session,
    manifest: dict[str, list[str]],
    *,
    college_id: uuid.UUID,
    email: str,
    name: str,
    role: str,
    pw_hash: str,
    now: datetime,
) -> User:
    norm = email.strip().lower()
    if not norm.startswith("demo."):
        raise RuntimeError(f"Demo user email must start with 'demo.': {norm}")
    if role == "college_admin":
        raise RuntimeError("Demo seed must never create college_admin accounts.")
    existing = db.query(User).filter(User.email == norm).first()
    if existing is not None:
        return existing
    u = User(
        college_id=college_id,
        email=norm,
        name=name,
        password_hash=pw_hash,
        role=role,
        status="active",
        email_verified_at=now,
    )
    db.add(u)
    db.flush()
    _track(manifest, "users", u.id)
    return u


def _ensure_role_via_invite(
    db: Session,
    manifest: dict[str, list[str]],
    *,
    club: Club,
    inviter: User,
    target: User,
    role: str,
    custom_title: str | None = None,
    permissions_json: dict | None = None,
    accept: bool = True,
    decline: bool = False,
    note: str | None = None,
    now: datetime,
) -> ClubRole | None:
    inv = (
        db.query(ClubRoleInvitation)
        .filter(
            ClubRoleInvitation.club_id == club.id,
            ClubRoleInvitation.to_user_id == target.id,
            ClubRoleInvitation.role == role,
        )
        .first()
    )
    perms = permissions_json or {}
    if inv is None:
        inv = ClubRoleInvitation(
            college_id=club.college_id,
            club_id=club.id,
            from_user_id=inviter.id,
            to_user_id=target.id,
            role=role,
            custom_title=custom_title,
            note=note,
            permissions_json=perms,
            status="accepted" if accept else ("declined" if decline else "pending"),
            responded_at=now if (accept or decline) else None,
        )
        db.add(inv)
        db.flush()
        _track(manifest, "club_role_invitations", inv.id)
        _audit(
            db, manifest, college_id=club.college_id, actor_id=inviter.id,
            action="club.role_invitation_sent", entity_type="club_role_invitation",
            entity_id=inv.id, meta={"club_id": str(club.id), "role": role},
        )
        _notify(
            db, manifest, user_id=target.id, college_id=club.college_id,
            category="club_role_invite",
            title=f"Invitation: {role.replace('_', ' ').title()} ({club.name})",
            body=f"{inviter.name} invited you as {role.replace('_', ' ')} for {club.name}.",
            data={"club_id": str(club.id), "invitation_id": str(inv.id), "role": role, "status": inv.status},
            read=bool(accept or decline),
        )
    if not accept:
        return None
    cr = (
        db.query(ClubRole)
        .filter(
            ClubRole.club_id == club.id,
            ClubRole.user_id == target.id,
            ClubRole.role == role,
            ClubRole.removed_at.is_(None),
        )
        .first()
    )
    if cr is None:
        cr = ClubRole(
            college_id=club.college_id,
            club_id=club.id,
            user_id=target.id,
            role=role,
            custom_title=custom_title,
            permissions_json=perms,
            appointed_by_user_id=inviter.id,
        )
        db.add(cr)
        db.flush()
        _track(manifest, "club_roles", cr.id)
    return cr


def _ensure_forum(
    db: Session,
    manifest: dict[str, list[str]],
    *,
    college_id: uuid.UUID,
    club_id: uuid.UUID | None,
    name: str,
    description: str,
    forum_type: str,
    visibility: str,
    creator_id: uuid.UUID,
    team_id: uuid.UUID | None = None,
) -> Forum:
    q = db.query(Forum).filter(Forum.college_id == college_id, Forum.forum_type == forum_type)
    q = q.filter(Forum.club_id.is_(None)) if club_id is None else q.filter(Forum.club_id == club_id)
    if team_id is not None:
        q = q.filter(Forum.team_id == team_id)
    if forum_type == "general":
        q = q.filter(Forum.visibility == "public")
    existing = q.first()
    if existing is not None:
        return existing
    f = Forum(
        college_id=college_id,
        club_id=club_id,
        name=name[:120],
        description=description,
        visibility=visibility,
        posting_policy="everyone",
        forum_type=forum_type,
        team_id=team_id,
        created_by_user_id=creator_id,
    )
    db.add(f)
    db.flush()
    _track(manifest, "forums", f.id)
    return f


def _ensure_forum_member(
    db: Session,
    manifest: dict[str, list[str]],
    forum: Forum,
    user: User,
    role: str = "member",
) -> None:
    if forum.forum_type == "general" and forum.visibility == "public" and user.role != "student":
        return
    if db.query(ForumMember).filter(ForumMember.forum_id == forum.id, ForumMember.user_id == user.id).first() is None:
        db.add(ForumMember(college_id=forum.college_id, forum_id=forum.id, user_id=user.id, role=role))
        db.flush()
        _track(manifest, "forum_members", forum.id)


def _ensure_forum_msg(
    db: Session,
    manifest: dict[str, list[str]],
    forum: Forum,
    sender: User,
    body: str,
    created_at: datetime,
    client_key: str,
) -> None:
    if db.query(ChatMessage).filter(ChatMessage.sender_user_id == sender.id, ChatMessage.client_msg_id == client_key).first():
        return
    m = ChatMessage(
        college_id=forum.college_id,
        forum_id=forum.id,
        sender_user_id=sender.id,
        client_msg_id=client_key,
        body=body,
        attachments_json=[],
        created_at=created_at,
    )
    db.add(m)
    db.flush()
    _track(manifest, "chat_messages", m.id)


def _ensure_dm_msg(
    db: Session,
    manifest: dict[str, list[str]],
    thread: DmThread,
    sender: User,
    body: str,
    created_at: datetime,
    client_key: str,
) -> None:
    if db.query(ChatMessage).filter(ChatMessage.sender_user_id == sender.id, ChatMessage.client_msg_id == client_key).first():
        return
    m = ChatMessage(
        college_id=thread.college_id,
        dm_thread_id=thread.id,
        sender_user_id=sender.id,
        client_msg_id=client_key,
        body=body,
        attachments_json=[],
        created_at=created_at,
    )
    db.add(m)
    thread.updated_at = max(thread.updated_at, created_at)
    db.flush()
    _track(manifest, "chat_messages", m.id)


def run_seed(db: Session, demo_password: str) -> dict[str, int]:
    """Seed compact, realistic SNUC demo data (~1 meaningful example per feature)."""
    set_rls_context(db, is_system=True)
    now = datetime.now(UTC)
    manifest = _load_manifest()
    pw_hash = hash_password(demo_password)

    # 1. Verify SNUC & sole real Primary College Administrator (NEVER modify them)
    college = db.query(College).filter(College.slug == "snuc").first()
    if college is None:
        raise RuntimeError("SNUC college ('snuc') not found.")
    if db.query(CollegeDomain).filter(CollegeDomain.college_id == college.id, CollegeDomain.is_active.is_(True)).first() is None:
        raise RuntimeError("Active SNUC email domain not found.")
    primary_admin = db.query(User).filter(User.email == REAL_ADMIN_EMAIL).first()
    if primary_admin is None or primary_admin.role != "college_admin" or primary_admin.status != "active":
        raise RuntimeError(f"Expected active primary college_admin {REAL_ADMIN_EMAIL} not found.")
    admin_users = db.query(User).filter(User.college_id == college.id, User.role == "college_admin", User.status == "active").all()
    if len(admin_users) != 1 or admin_users[0].id != primary_admin.id:
        raise RuntimeError(f"Expected exactly 1 active college_admin for SNUC, found {len(admin_users)}.")
    admin_appts = db.query(CollegeAdminAppointment).filter(CollegeAdminAppointment.college_id == college.id, CollegeAdminAppointment.status == "active").all()
    if len(admin_appts) != 1 or admin_appts[0].user_id != primary_admin.id:
        raise RuntimeError(f"Expected exactly 1 active college_admin appointment for SNUC, found {len(admin_appts)}.")

    admin_forum = db.query(Forum).filter(Forum.college_id == college.id, Forum.club_id.is_(None), Forum.forum_type == "college_faculty").first()
    if admin_forum is None:
        admin_forum = _ensure_forum(
            db, manifest, college_id=college.id, club_id=None,
            name="Administrator Coordination Forum",
            description="Private coordination space for the College Administrator and active Faculty Coordinators.",
            forum_type="college_faculty", visibility="private_hidden", creator_id=primary_admin.id,
        )

    # 2. Compact 6 demo accounts (2 faculty + 4 students; 0 demo college_admins)
    ramesh = _get_or_create_user(db, manifest, college_id=college.id, email="demo.prof.ramesh@snuchennai.edu.in", name="Dr. Ramesh Kumar (Demo)", role="faculty", pw_hash=pw_hash, now=now)
    meera = _get_or_create_user(db, manifest, college_id=college.id, email="demo.prof.meera@snuchennai.edu.in", name="Dr. Meera Sundaram (Demo)", role="faculty", pw_hash=pw_hash, now=now)
    for fac, emp_id, dept, desig in (
        (ramesh, "88000001", "CSE", "Professor"),
        (meera, "88000002", "CSE", "Associate Professor"),
    ):
        if db.query(FacultyProfile).filter_by(user_id=fac.id).first() is None:
            db.add(FacultyProfile(user_id=fac.id, college_id=college.id, title="Dr.", employee_id=emp_id, kind="faculty", department=dept, designation=desig))
            db.flush()
            _track(manifest, "faculty_profiles", fac.id)

    aarav = _get_or_create_user(db, manifest, college_id=college.id, email="demo.aarav@snuchennai.edu.in", name="Aarav Sharma (Demo)", role="student", pw_hash=pw_hash, now=now)
    ananya = _get_or_create_user(db, manifest, college_id=college.id, email="demo.ananya@snuchennai.edu.in", name="Ananya Venkat (Demo)", role="student", pw_hash=pw_hash, now=now)
    pranav = _get_or_create_user(db, manifest, college_id=college.id, email="demo.pranav@snuchennai.edu.in", name="Pranav Reddy (Demo)", role="student", pw_hash=pw_hash, now=now)
    nikhil = _get_or_create_user(db, manifest, college_id=college.id, email="demo.nikhil@snuchennai.edu.in", name="Nikhil Bhat (Demo)", role="student", pw_hash=pw_hash, now=now)
    for stu, reg_no, batch, grad, spec, sec in (
        (aarav, "99000001", "2024-2028", 2028, "AI & ML", "A"),
        (ananya, "99000002", "2024-2028", 2028, "Systems", "A"),
        (pranav, "99000003", "2025-2029", 2029, "Cloud", "B"),
        (nikhil, "99000004", "2026-2030", 2030, "General", "B"),
    ):
        if db.query(StudentProfile).filter_by(user_id=stu.id).first() is None:
            db.add(StudentProfile(user_id=stu.id, college_id=college.id, reg_number=reg_no, batch=batch, grad_year=grad, stream="CSE", specialization=spec, class_section=sec))
            db.flush()
            _track(manifest, "student_profiles", stu.id)
        if db.query(ExtendedProfile).filter_by(user_id=stu.id).first() is None:
            db.add(
                ExtendedProfile(
                    user_id=stu.id, college_id=college.id,
                    headline=f"CSE · {spec} · Demo Student",
                    bio="SNUC student demo profile for CampusLine workflows.",
                    skills_json=["Python", "React Native", spec],
                    certifications_json=["CampusLine Verified Builder (Demo)"],
                )
            )
            db.flush()
            _track(manifest, "extended_profiles", stu.id)

    # 3. One club with meaningful role & vertical hierarchy
    club = db.query(Club).filter_by(college_id=college.id, slug="demo-coding-dev").first()
    if club is None:
        club = Club(
            college_id=college.id,
            name="Coding & Development Club",
            slug="demo-coding-dev",
            short_tagline="Official SNUC Coding & Development Club (Demo)",
            description="Student-led engineering club hosting hackathons, workshops, and collaborative builds.",
            category="Technical",
            ticket_color="#2563EB",
            joining_mode="application",
            application_form_json=[
                {"id": "motivation", "label": "Why do you want to join?", "type": "text", "required": True},
            ],
            created_by_user_id=primary_admin.id,
        )
        db.add(club)
        db.flush()
        _track(manifest, "clubs", club.id)

    # Roles via invitation acceptance workflow
    _ensure_role_via_invite(db, manifest, club=club, inviter=primary_admin, target=ramesh, role="faculty_coordinator", accept=True, note="Official faculty coordinator", now=now)
    _ensure_role_via_invite(db, manifest, club=club, inviter=primary_admin, target=meera, role="faculty_advisor", accept=True, note="Read-only oversight advisor", now=now)
    _ensure_role_via_invite(db, manifest, club=club, inviter=ramesh, target=aarav, role="club_head", custom_title="President", accept=True, now=now)
    # Explicit create_activity ONLY on Senior Core
    _ensure_role_via_invite(db, manifest, club=club, inviter=ramesh, target=ananya, role="senior_core", custom_title="Operations Lead", permissions_json={"create_activity": True}, accept=True, now=now)
    # Junior Core has ZERO automatic create_activity permission
    _ensure_role_via_invite(db, manifest, club=club, inviter=ramesh, target=pranav, role="junior_core", accept=True, now=now)
    # One declined invite example (nikhil remains ordinary student/member)
    _ensure_role_via_invite(db, manifest, club=club, inviter=ramesh, target=nikhil, role="junior_core", accept=False, decline=True, note="Prefers ordinary membership", now=now)

    # One approved club application -> ordinary member (nikhil) + one club follow
    if db.query(ClubApplication).filter_by(club_id=club.id, user_id=nikhil.id).first() is None:
        ca = ClubApplication(college_id=college.id, club_id=club.id, user_id=nikhil.id, answers_json={"motivation": "Excited to build!"}, status="approved", reviewed_by_user_id=ramesh.id, review_note="Welcome aboard!", reviewed_at=now - timedelta(days=2))
        db.add(ca)
        db.flush()
        _track(manifest, "club_applications", ca.id)
    if db.query(ClubRole).filter_by(club_id=club.id, user_id=nikhil.id, role="member", removed_at=None).first() is None:
        mr = ClubRole(college_id=college.id, club_id=club.id, user_id=nikhil.id, role="member", permissions_json={}, appointed_by_user_id=ramesh.id)
        db.add(mr)
        db.flush()
        _track(manifest, "club_roles", mr.id)
    if db.query(ClubFollow).filter_by(club_id=club.id, user_id=nikhil.id).first() is None:
        db.add(ClubFollow(college_id=college.id, club_id=club.id, user_id=nikhil.id))
        db.flush()
        _track(manifest, "club_follows", club.id)

    # Forums (Open Club Forum STRICTLY student-only)
    f_open = _ensure_forum(db, manifest, college_id=college.id, club_id=club.id, name="Coding & Development Club Open Forum", description="Student-only open discussion forum.", forum_type="general", visibility="public", creator_id=primary_admin.id)
    f_fac = _ensure_forum(db, manifest, college_id=college.id, club_id=club.id, name="Club Faculty Coordination", description="Private coordinator and advisor space.", forum_type="faculty_coordinators", visibility="private_hidden", creator_id=ramesh.id)
    f_mem = _ensure_forum(db, manifest, college_id=college.id, club_id=club.id, name="Club Members Forum", description="Private forum for active official club members.", forum_type="club_members", visibility="private_hidden", creator_id=ramesh.id)
    f_org = _ensure_forum(db, manifest, college_id=college.id, club_id=club.id, name="Club Organizing", description="Accepted organizing verticals & leadership.", forum_type="organizing", visibility="private_hidden", creator_id=aarav.id)

    _ensure_forum_member(db, manifest, admin_forum, ramesh, role="member")
    _ensure_forum_member(db, manifest, f_fac, ramesh, role="admin")
    _ensure_forum_member(db, manifest, f_fac, meera, role="member")
    for m_u, m_r in ((ramesh, "admin"), (aarav, "admin"), (ananya, "member"), (pranav, "member"), (nikhil, "member")):
        _ensure_forum_member(db, manifest, f_mem, m_u, role=m_r)
    _ensure_forum_member(db, manifest, f_org, aarav, role="admin")
    _ensure_forum_member(db, manifest, f_org, ananya, role="member")
    # Open Club Forum: STUDENTS ONLY
    for s_u, s_r in ((aarav, "admin"), (ananya, "member"), (pranav, "member"), (nikhil, "member")):
        _ensure_forum_member(db, manifest, f_open, s_u, role=s_r)

    # Nested verticals (parent + child) with vertical_head (ananya) & vertical_member (pranav)
    v_parent = db.query(ClubTeam).filter_by(club_id=club.id, name="Web Engineering").first()
    if v_parent is None:
        v_parent = ClubTeam(college_id=college.id, club_id=club.id, name="Web Engineering", description="Frontend & API engineering vertical.", created_by_user_id=aarav.id)
        db.add(v_parent)
        db.flush()
        _track(manifest, "club_teams", v_parent.id)
        vf1 = _ensure_forum(db, manifest, college_id=college.id, club_id=club.id, name="Web Engineering Vertical", description="Private team forum for Web Engineering.", forum_type="team", visibility="private_hidden", creator_id=aarav.id, team_id=v_parent.id)
        v_parent.forum_id = vf1.id
        _ensure_forum_member(db, manifest, vf1, aarav, role="admin")
    v_child = db.query(ClubTeam).filter_by(club_id=club.id, name="Mobile & Cloud").first()
    if v_child is None:
        v_child = ClubTeam(college_id=college.id, club_id=club.id, name="Mobile & Cloud", description="Sub-vertical for Expo & FastAPI deployment.", parent_vertical_id=v_parent.id, created_by_user_id=aarav.id)
        db.add(v_child)
        db.flush()
        _track(manifest, "club_teams", v_child.id)
        vf2 = _ensure_forum(db, manifest, college_id=college.id, club_id=club.id, name="Mobile & Cloud Vertical", description="Private team forum for Mobile & Cloud.", forum_type="team", visibility="private_hidden", creator_id=aarav.id, team_id=v_child.id)
        v_child.forum_id = vf2.id
        _ensure_forum_member(db, manifest, vf2, aarav, role="admin")

    for tm, usr, pos, perms in (
        (v_parent, ananya, "vertical_head", {"create_activity": True, "manage_verticals": True}),
        (v_parent, pranav, "vertical_member", {}),
        (v_child, ananya, "vertical_head", {"create_activity": True}),
    ):
        if db.query(ClubTeamMember).filter_by(team_id=tm.id, user_id=usr.id).first() is None:
            db.add(ClubTeamMember(team_id=tm.id, user_id=usr.id, college_id=college.id, status="accepted", position=pos, permissions_json=perms, invited_by_user_id=aarav.id, responded_at=now - timedelta(days=1)))
            db.flush()
            _track(manifest, "club_team_members", tm.id)
            if tm.forum_id:
                tf_obj = db.query(Forum).filter_by(id=tm.forum_id).one()
                _ensure_forum_member(db, manifest, tf_obj, usr, role="member")

    # Seed concise realistic forum messages
    _ensure_forum_msg(db, manifest, admin_forum, ramesh, "Buildathon schedule is uploaded and ready for review.", now - timedelta(days=2), "demo-c-adm-1")
    _ensure_forum_msg(db, manifest, f_fac, ramesh, "Dr. Meera, please review the Buildathon mentor roster.", now - timedelta(days=1), "demo-c-fac-1")
    _ensure_forum_msg(db, manifest, f_fac, meera, "Looks balanced — advisor oversight notes look good.", now - timedelta(hours=18), "demo-c-fac-2")
    _ensure_forum_msg(db, manifest, f_mem, aarav, "Core sync tonight at 6 PM in Lab 302.", now - timedelta(hours=12), "demo-c-mem-1")
    _ensure_forum_msg(db, manifest, f_open, aarav, "Welcome to the student-only Open Club Forum!", now - timedelta(hours=8), "demo-c-open-1")
    _ensure_forum_msg(db, manifest, f_open, nikhil, "Are beginners welcome in the Buildathon?", now - timedelta(hours=6), "demo-c-open-2")

    # 4. Three meaningful events (upcoming full+waitlist+paid+scanner, completed QR+OD+refund+revoked scanner, fest sub-event)
    def _ensure_event(title: str, cat: str, venue: str, mode: str, start_delta: timedelta, dur_h: int, cap: int, price_paise: int, creator: User, *, team_event: bool = False, parent_event_id: uuid.UUID | None = None) -> Event:
        existing = db.query(Event).filter_by(college_id=college.id, title=title).first()
        if existing is not None:
            return existing
        start_at = now + start_delta
        ev = Event(
            college_id=college.id, club_id=club.id, parent_event_id=parent_event_id,
            title=title, description=f"{title} hosted by {club.name}.",
            category=cat, venue=venue, delivery_mode=mode, eligibility_text="Open to all active SNUC students.",
            start_at=start_at, end_at=start_at + timedelta(hours=dur_h),
            capacity=cap, price_paise=price_paise, currency="INR",
            is_team_event=team_event, team_min_size=2 if team_event else 1, team_max_size=4 if team_event else 1,
            waitlist_enabled=True, od_eligible=True, refund_allowed=(price_paise > 0), refund_cutoff_hours=24,
            is_published=True, is_cancelled=False, accent_color=club.ticket_color,
            form_schema_json=[{"id": "track", "label": "Preferred track", "type": "text", "required": False}],
            tags_json=[cat.lower(), mode, "demo"],
            reg_open_at=now - timedelta(days=7), reg_close_at=start_at - timedelta(hours=2),
            created_by_user_id=creator.id,
        )
        db.add(ev)
        db.flush()
        _track(manifest, "events", ev.id)
        return ev

    ev_upcoming = _ensure_event("SNUC 24-Hour Buildathon", "Hackathon", "Innovation Arena", "offline", timedelta(days=7), 24, 2, 29900, ramesh, team_event=True)
    ev_done = _ensure_event("Full-Stack Engineering Workshop", "Workshop", "Lab 302", "hybrid", timedelta(days=-3), 3, 20, 14900, ananya)
    ev_sub = _ensure_event("TechNova Code Sprint", "Competition", "Lab Block A", "offline", timedelta(days=14, hours=2), 4, 60, 0, ramesh, parent_event_id=ev_upcoming.id)

    # One fest + one sub-event + one fest pass purchase
    fest = db.query(Fest).filter_by(college_id=college.id, name="SNUC TechNova 2027").first()
    if fest is None:
        fest = Fest(college_id=college.id, name="SNUC TechNova 2027", description="Annual flagship SNUC technical fest.", start_at=now + timedelta(days=14), end_at=now + timedelta(days=16), od_per_day=True, is_paid=True, pass_price_paise=49900, pass_capacity=200, is_published=True, created_by_user_id=primary_admin.id)
        db.add(fest)
        db.flush()
        _track(manifest, "fests", fest.id)
    fp = db.query(FestPass).filter_by(fest_id=fest.id).first()
    if fp is None:
        fp = FestPass(college_id=college.id, fest_id=fest.id, name="General Admission Pass", pass_type="common", price_paise=49900, capacity=200)
        db.add(fp)
        db.flush()
        _track(manifest, "fest_passes", fp.id)
    if db.query(FestSubEvent).filter_by(fest_id=fest.id, event_id=ev_sub.id).first() is None:
        db.add(FestSubEvent(fest_id=fest.id, event_id=ev_sub.id, college_id=college.id, tier="standard"))
        db.flush()
        _track(manifest, "fest_sub_events", fest.id)
    if db.query(FestPassPurchase).filter_by(pass_id=fp.id, user_id=nikhil.id).first() is None:
        fb = FestPassPurchase(college_id=college.id, pass_id=fp.id, user_id=nikhil.id, selected_event_ids_json=[str(ev_sub.id)], status="confirmed", amount_paise=49900, provider="demo_test", provider_order_id=f"order_demo_fest_{uuid.uuid4().hex[:12]}", provider_payment_id=f"pay_demo_fest_{uuid.uuid4().hex[:12]}", paid_at=now - timedelta(days=1))
        db.add(fb)
        db.flush()
        _track(manifest, "fest_pass_purchases", fb.id)

    # 5. Event registrations, demo_test payments/refund, waitlist, QR tickets, attendance, OD & event_scanners
    def _ensure_reg(ev: Event, student: User, status: str, *, od_marked: bool = False, refunded: bool = False) -> EventRegistration:
        reg = db.query(EventRegistration).filter_by(event_id=ev.id, user_id=student.id).first()
        if reg is not None:
            return reg
        reg = EventRegistration(
            college_id=college.id, event_id=ev.id, user_id=student.id,
            status=status, amount_paise=ev.price_paise, od_marked=od_marked,
            answers_json={"track": "Full-Stack", "demo": True},
            cancelled_at=now - timedelta(hours=10) if status in ("cancelled", "refunded") else None,
        )
        db.add(reg)
        db.flush()
        _track(manifest, "event_registrations", reg.id)
        if ev.price_paise > 0 and status in ("confirmed", "refunded"):
            po = PaymentOrder(
                college_id=college.id, registration_id=reg.id, user_id=student.id,
                provider="demo_test",
                provider_order_id=f"order_demo_{reg.id.hex[:16]}",
                provider_payment_id=f"pay_demo_{reg.id.hex[:16]}",
                amount_paise=ev.price_paise, currency="INR",
                status="refunded" if refunded else "paid",
                refund_id=f"rfnd_demo_{reg.id.hex[:12]}" if refunded else None,
                paid_at=now - timedelta(days=2),
                refunded_at=now - timedelta(hours=6) if refunded else None,
            )
            db.add(po)
            db.flush()
            _track(manifest, "payment_orders", po.id)
        if status == "confirmed":
            qr = QrTicket(college_id=college.id, event_id=ev.id, registration_id=reg.id, user_id=student.id, qr_payload=sign_ticket_payload(reg.id, ev.id, student.id), is_revoked=False)
            db.add(qr)
            db.flush()
            _track(manifest, "qr_tickets", qr.id)
        return reg

    # Buildathon: 2/2 confirmed + 1 waitlist_offered + 1 waitlisted (All records: 4)
    _ensure_reg(ev_upcoming, nikhil, "confirmed")
    _ensure_reg(ev_upcoming, aarav, "confirmed")
    wl_reg = _ensure_reg(ev_upcoming, ananya, "waitlist_offered")
    _ensure_reg(ev_upcoming, pranav, "waitlisted")
    if db.query(WaitlistOffer).filter_by(registration_id=wl_reg.id).first() is None:
        wo = WaitlistOffer(college_id=college.id, event_id=ev_upcoming.id, registration_id=wl_reg.id, status="offered", expires_at=now + timedelta(hours=12))
        db.add(wo)
        db.flush()
        _track(manifest, "waitlist_offers", wo.id)

    # Team + bookmark on Buildathon
    ht = db.query(EventTeam).filter_by(event_id=ev_upcoming.id, name="SNUC Builders").first()
    if ht is None:
        ht = EventTeam(college_id=college.id, event_id=ev_upcoming.id, name="SNUC Builders", leader_user_id=aarav.id, invite_code="DEMOBLD1")
        db.add(ht)
        db.flush()
        _track(manifest, "event_teams", ht.id)
        for mk in (aarav, nikhil):
            db.add(EventTeamMember(team_id=ht.id, user_id=mk.id, event_id=ev_upcoming.id, college_id=college.id))
            db.flush()
            _track(manifest, "event_team_members", ht.id)
    if db.query(EventBookmark).filter_by(event_id=ev_upcoming.id, user_id=nikhil.id).first() is None:
        db.add(EventBookmark(college_id=college.id, event_id=ev_upcoming.id, user_id=nikhil.id))
        db.flush()
        _track(manifest, "event_bookmarks", ev_upcoming.id)

    # Completed workshop: attendance + OD + duplicate-scan rejection + refunded order
    done_reg = _ensure_reg(ev_done, nikhil, "confirmed", od_marked=True)
    _ensure_reg(ev_done, pranav, "refunded", refunded=True)
    asess = db.query(AttendanceSession).filter_by(event_id=ev_done.id, name="Main Gate Check-in").first()
    if asess is None:
        asess = AttendanceSession(college_id=college.id, event_id=ev_done.id, name="Main Gate Check-in", is_open=False, created_by_user_id=ramesh.id, closed_at=now - timedelta(days=3))
        db.add(asess)
        db.flush()
        _track(manifest, "attendance_sessions", asess.id)
    if db.query(AttendanceRecord).filter_by(session_id=asess.id, registration_id=done_reg.id).first() is None:
        ar = AttendanceRecord(college_id=college.id, session_id=asess.id, registration_id=done_reg.id, scanned_by_user_id=ramesh.id, method="qr", scanned_at=now - timedelta(days=3))
        db.add(ar)
        db.flush()
        _track(manifest, "attendance_records", ar.id)
    if db.query(AttendanceRejection).filter_by(event_id=ev_done.id).first() is None:
        rej = AttendanceRejection(college_id=college.id, event_id=ev_done.id, session_id=asess.id, scanned_by_user_id=ramesh.id, reason="Duplicate QR scan prevented (already checked in)")
        db.add(rej)
        db.flush()
        _track(manifest, "attendance_rejections", rej.id)

    # Event-level QR scanner duty examples: 1 active (ananya on Buildathon) + 1 revoked (pranav on Workshop)
    if db.query(EventScanner).filter_by(event_id=ev_upcoming.id, user_id=ananya.id).first() is None:
        sc_active = EventScanner(college_id=college.id, event_id=ev_upcoming.id, user_id=ananya.id, assigned_by_user_id=aarav.id)
        db.add(sc_active)
        db.flush()
        _track(manifest, "event_scanners", sc_active.id)
    if db.query(EventScanner).filter_by(event_id=ev_done.id, user_id=pranav.id).first() is None:
        sc_revoked = EventScanner(college_id=college.id, event_id=ev_done.id, user_id=pranav.id, assigned_by_user_id=aarav.id, revoked_at=now - timedelta(days=2))
        db.add(sc_revoked)
        db.flush()
        _track(manifest, "event_scanners", sc_revoked.id)

    # 6. Direct Messaging: 1 accepted thread + 1 pending request + 1 DM block
    low, high = (nikhil.id, aarav.id) if nikhil.id < aarav.id else (aarav.id, nikhil.id)
    dm_req_acc = db.query(DmRequest).filter_by(college_id=college.id, sender_user_id=nikhil.id, recipient_user_id=aarav.id).first()
    if dm_req_acc is None:
        thread = DmThread(college_id=college.id, user_low_id=low, user_high_id=high, status="active", updated_at=now)
        db.add(thread)
        db.flush()
        _track(manifest, "dm_threads", thread.id)
        dm_req_acc = DmRequest(college_id=college.id, sender_user_id=nikhil.id, recipient_user_id=aarav.id, initial_message="Hey Aarav! Excited to join the Buildathon team.", status="accepted", thread_id=thread.id, responded_at=now - timedelta(hours=5))
        db.add(dm_req_acc)
        db.flush()
        _track(manifest, "dm_requests", dm_req_acc.id)
        thread.accepted_request_id = dm_req_acc.id
        _ensure_dm_msg(db, manifest, thread, nikhil, "Hey Aarav! Excited to join the Buildathon team.", now - timedelta(hours=5), "demo-c-dm-1")
        _ensure_dm_msg(db, manifest, thread, aarav, "Welcome! See you at the Innovation Arena.", now - timedelta(hours=2), "demo-c-dm-2")
        db.add(ChatReadCursor(user_id=aarav.id, scope_type="dm", scope_id=thread.id, college_id=college.id, last_read_at=now))
        db.flush()
        _track(manifest, "chat_read_cursors", thread.id)
    if db.query(DmRequest).filter_by(college_id=college.id, sender_user_id=pranav.id, recipient_user_id=aarav.id).first() is None:
        dm_req_pend = DmRequest(college_id=college.id, sender_user_id=pranav.id, recipient_user_id=aarav.id, initial_message="Can I help with check-in logistics?", status="pending")
        db.add(dm_req_pend)
        db.flush()
        _track(manifest, "dm_requests", dm_req_pend.id)
        _notify(db, manifest, user_id=aarav.id, college_id=college.id, category="dm_request", title="Message Request from Pranav", body="Can I help with check-in logistics?", data={"request_id": str(dm_req_pend.id)})
    if db.query(UserBlock).filter_by(blocker_user_id=ananya.id, blocked_user_id=pranav.id).first() is None:
        db.add(UserBlock(college_id=college.id, blocker_user_id=ananya.id, blocked_user_id=pranav.id))
        db.flush()
        _track(manifest, "user_blocks", ananya.id)

    # 7. One teammate-finder post + one pending request
    tp = db.query(TeammatePost).filter_by(college_id=college.id, title="Need UI/UX Designer for Buildathon").first()
    if tp is None:
        tp = TeammatePost(college_id=college.id, user_id=aarav.id, event_id=ev_upcoming.id, title="Need UI/UX Designer for Buildathon", looking_for="Figma + React Native collaborator", skills_json=["Figma", "React Native"], max_team_size=4, is_open=True)
        db.add(tp)
        db.flush()
        _track(manifest, "teammate_posts", tp.id)
        tr = TeammateRequest(college_id=college.id, post_id=tp.id, requester_user_id=nikhil.id, note="Happy to contribute UI prototypes!", status="pending")
        db.add(tr)
        db.flush()
        _track(manifest, "teammate_requests", tr.id)

    # 8. One admin calendar entry
    if db.query(AdminCalendarEntry).filter_by(owner_user_id=primary_admin.id, title="Faculty Coordinator Sync").first() is None:
        ce = AdminCalendarEntry(college_id=college.id, owner_user_id=primary_admin.id, title="Faculty Coordinator Sync", description="Review TechNova 2027 & Buildathon logistics.", location="Conference Room B", category="coordination", start_at=now + timedelta(days=3, hours=2), end_at=now + timedelta(days=3, hours=4))
        db.add(ce)
        db.flush()
        _track(manifest, "admin_calendar_entries", ce.id)

    # 9. Small set of representative notifications
    _notify(db, manifest, user_id=nikhil.id, college_id=college.id, category="event_booking", title="Confirmed: SNUC 24-Hour Buildathon", body="Your demo QR ticket is ready in Wallet.", data={"event_id": str(ev_upcoming.id)})
    _notify(db, manifest, user_id=nikhil.id, college_id=college.id, category="od_update", title="OD Approved: Full-Stack Engineering Workshop", body="Attendance checked in and OD marked.", data={"event_id": str(ev_done.id)}, read=True)
    _notify(db, manifest, user_id=ananya.id, college_id=college.id, category="event_waitlist", title="Seat Offered: SNUC 24-Hour Buildathon", body="Accept your waitlist offer before it expires.", data={"event_id": str(ev_upcoming.id)})
    _notify(db, manifest, user_id=ananya.id, college_id=college.id, category="event_scanner_duty", title="QR Check-In Duty: SNUC 24-Hour Buildathon", body="You are assigned event-level QR scanning duty.", data={"event_id": str(ev_upcoming.id)})

    _save_manifest(manifest)
    db.commit()
    return {k: len(v) for k, v in manifest.items() if k != "tag"}


def run_status(db: Session) -> dict[str, int]:
    set_rls_context(db, is_system=True)
    manifest = _load_manifest()
    return {k: len(v) for k, v in manifest.items() if k != "tag"}


def run_cleanup(db: Session) -> dict[str, int]:
    """Delete ONLY records tracked in `.demo_seed_manifest.json` in reverse FK order."""
    set_rls_context(db, is_system=True)
    manifest = _load_manifest()
    if manifest.get("tag") != [DEMO_TAG]:
        raise RuntimeError("No valid SNUC demo seed manifest found. Nothing deleted.")

    # Break circular / self FKs on tracked demo rows before deleting
    if manifest.get("dm_requests"):
        db.execute(text("UPDATE dm_requests SET thread_id = NULL WHERE id::text = ANY(:ids)"), {"ids": manifest["dm_requests"]})
    if manifest.get("dm_threads"):
        db.execute(text("UPDATE dm_threads SET accepted_request_id = NULL WHERE id::text = ANY(:ids)"), {"ids": manifest["dm_threads"]})
    if manifest.get("events"):
        db.execute(text("UPDATE events SET parent_event_id = NULL WHERE id::text = ANY(:ids)"), {"ids": manifest["events"]})
    if manifest.get("club_teams"):
        db.execute(text("UPDATE club_teams SET parent_vertical_id = NULL WHERE id::text = ANY(:ids)"), {"ids": manifest["club_teams"]})

    deleted: dict[str, int] = {}
    for table, id_col in CLEANUP_ORDER:
        ids = manifest.get(table, [])
        if not ids:
            continue
        if table == "users":
            res = db.execute(text(f"DELETE FROM {table} WHERE {id_col}::text = ANY(:ids) AND email LIKE 'demo.%@snuchennai.edu.in'"), {"ids": ids})
        elif table == "forums":
            res = db.execute(text(f"DELETE FROM {table} WHERE {id_col}::text = ANY(:ids) AND club_id IS NOT NULL"), {"ids": ids})
        elif table == "forum_members":
            res = db.execute(
                text(f"DELETE FROM {table} WHERE {id_col}::text = ANY(:ids) AND user_id IN (SELECT id FROM users WHERE email LIKE 'demo.%@snuchennai.edu.in')"),
                {"ids": ids},
            )
        else:
            res = db.execute(text(f"DELETE FROM {table} WHERE {id_col}::text = ANY(:ids)"), {"ids": ids})
        deleted[table] = res.rowcount or 0

    db.commit()
    if MANIFEST_PATH.exists():
        MANIFEST_PATH.unlink()
    return deleted


def main() -> None:
    parser = argparse.ArgumentParser(description="Compact SNUC CampusLine demo seed (0016)")
    parser.add_argument("action", choices=("seed", "status", "cleanup"))
    args = parser.parse_args()

    settings = get_settings()
    pw = _assert_safe_target(settings, settings.database_migration_url, require_password=(args.action == "seed"))
    eng = create_engine(settings.database_migration_url, future=True)
    Local = sessionmaker(bind=eng, autoflush=False, autocommit=False, future=True)
    try:
        with Local() as db:
            if args.action == "seed":
                assert pw is not None
                print("DEMO_SEED_SNUC_COMPLETE:", json.dumps(run_seed(db, pw), indent=2, sort_keys=True))
            elif args.action == "status":
                print("DEMO_SEED_SNUC_STATUS:", json.dumps(run_status(db), indent=2, sort_keys=True))
            else:
                print("DEMO_SEED_SNUC_CLEANED:", json.dumps(run_cleanup(db), indent=2, sort_keys=True))
    finally:
        eng.dispose()


if __name__ == "__main__":
    main()
