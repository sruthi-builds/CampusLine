"""Idempotent CampusLine realistic demo-data enrichment (DRY-RUN by default).

Populates missing examples across the existing 3 SNUC clubs using ONLY the 13 existing accounts
(7 real + 6 demo). Zero schema changes, zero account/password/role changes, zero deletions,
zero live payments (`provider='demo_test'` strictly for seeded historical demo rows).

SAFETY:
- NEVER touches `lifelens`.
- NEVER creates, deletes, deactivates, or alters credentials/base roles of any user.
- NEVER modifies existing `Coding & Development Club` appointments or `Amrutha`/`Neel`/`Hareeni`
  appointments (`Robotics & AI Society`).
- NEVER alters existing `SNUC TechNova 2027` fest dates or existing `payment_orders`.
- Defaults to `--dry-run`; requires `--apply --confirm-live` for any writes.
"""

from __future__ import annotations

import argparse
import sys
import uuid
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings
from app.core.database import set_rls_context
from app.models.stage1 import College, Notification, Report, User
from app.models.stage2 import Club, ClubApplication, ClubRole, ClubTeam, ClubTeamMember
from app.models.stage3 import (
    AttendanceRecord,
    AttendanceRejection,
    AttendanceSession,
    Event,
    EventRegistration,
    EventScanner,
    PaymentOrder,
    QrTicket,
)
from app.models.stage4 import (
    AdminCalendarEntry,
    ChatMessage,
    Forum,
    ForumMember,
    TeammatePost,
    TeammateRequest,
)
from app.services.qr_signing import sign_ticket_payload

COLLEGE_SLUG = "snuc"
CLIENT_MSG_PREFIX = "demo_enrich_"


def _get_user(db: Session, college_id: UUID, email: str) -> User:
    u = db.query(User).filter(User.college_id == college_id, User.email == email).first()
    if u is None:
        raise RuntimeError(f"Expected existing account missing: {email}")
    return u


def _get_club(db: Session, college_id: UUID, slug: str) -> Club:
    cl = db.query(Club).filter(Club.college_id == college_id, Club.slug == slug).first()
    if cl is None:
        raise RuntimeError(f"Expected existing club missing: {slug}")
    return cl


def _get_forum(
    db: Session,
    college_id: UUID,
    club_id: UUID | None,
    forum_type: str,
    team_name: str | None = None,
) -> Forum | None:
    q = db.query(Forum).filter(Forum.college_id == college_id, Forum.forum_type == forum_type)
    q = q.filter(Forum.club_id.is_(None)) if club_id is None else q.filter(Forum.club_id == club_id)
    if team_name is not None:
        tm = (
            db.query(ClubTeam)
            .filter(ClubTeam.college_id == college_id, ClubTeam.club_id == club_id, ClubTeam.name == team_name)
            .first()
        )
        if tm is None or tm.forum_id is None:
            return None
        return db.query(Forum).filter(Forum.id == tm.forum_id).first()
    return q.order_by(Forum.created_at.asc()).first()


def _ensure_forum_member(db: Session, forum: Forum, user_id: UUID, role: str, *, dry_run: bool, stats: dict) -> bool:
    exists = (
        db.query(ForumMember.user_id)
        .filter(ForumMember.college_id == forum.college_id, ForumMember.forum_id == forum.id, ForumMember.user_id == user_id)
        .first()
    )
    if exists is not None:
        return False
    stats["forum_members_added"] += 1
    if not dry_run:
        db.add(ForumMember(college_id=forum.college_id, forum_id=forum.id, user_id=user_id, role=role))
        db.flush()
    return True


def _ensure_msg(
    db: Session,
    forum: Forum,
    sender: User,
    key: str,
    body: str,
    created_at: datetime,
    *,
    dry_run: bool,
    stats: dict,
) -> ChatMessage | None:
    cmid = f"{CLIENT_MSG_PREFIX}{key}"[:80]
    existing = db.query(ChatMessage).filter(ChatMessage.sender_user_id == sender.id, ChatMessage.client_msg_id == cmid).first()
    if existing is not None:
        return existing
    stats["chat_messages_added"] += 1
    if dry_run:
        return None
    msg = ChatMessage(
        college_id=forum.college_id,
        forum_id=forum.id,
        sender_user_id=sender.id,
        client_msg_id=cmid,
        body=body,
        created_at=created_at,
    )
    db.add(msg)
    db.flush()
    return msg


def _ensure_event(
    db: Session,
    *,
    college_id: UUID,
    club: Club,
    creator: User,
    spec: dict,
    dry_run: bool,
    stats: dict,
) -> Event | None:
    existing = (
        db.query(Event)
        .filter(Event.college_id == college_id, Event.club_id == club.id, Event.title == spec["title"])
        .first()
    )
    if existing is not None:
        return existing
    stats["events_added"].append(f"{club.slug}: {spec['title']} ({spec['category']}, {spec['price_paise']}p, pub={spec['is_published']})")
    if dry_run:
        return None
    ev = Event(
        college_id=college_id,
        club_id=club.id,
        title=spec["title"],
        description=spec["description"],
        category=spec["category"],
        venue=spec["venue"],
        delivery_mode=spec.get("delivery_mode", "offline"),
        eligibility_text=spec.get("eligibility_text", "Open to all SNUC students"),
        conflict_override_reason=spec.get("conflict_override_reason"),
        start_at=spec["start_at"],
        end_at=spec["end_at"],
        reg_close_at=spec.get("reg_close_at"),
        capacity=spec["capacity"],
        price_paise=spec["price_paise"],
        currency="INR",
        is_team_event=spec.get("is_team_event", False),
        team_min_size=spec.get("team_min_size", 1),
        team_max_size=spec.get("team_max_size", 1),
        waitlist_enabled=True,
        od_eligible=spec.get("od_eligible", True),
        refund_allowed=True,
        refund_cutoff_hours=24,
        is_published=spec["is_published"],
        is_cancelled=False,
        tags_json=spec.get("tags", []),
        created_by_user_id=creator.id,
    )
    db.add(ev)
    db.flush()
    return ev


def _ensure_reg_and_demo_payment(
    db: Session,
    *,
    ev: Event,
    user: User,
    reg_status: str,
    od_marked: bool = False,
    pay_status: str | None = None,
    issue_qr: bool = False,
    order_key: str | None = None,
    note: str | None = None,
    now: datetime,
    dry_run: bool,
    stats: dict,
) -> EventRegistration | None:
    existing = (
        db.query(EventRegistration)
        .filter(
            EventRegistration.college_id == ev.college_id,
            EventRegistration.event_id == ev.id,
            EventRegistration.user_id == user.id,
        )
        .first()
    )
    if existing is not None:
        return existing
    stats["registrations_added"] += 1
    if pay_status is not None:
        stats["demo_payments_added"] += 1
    if issue_qr:
        stats["qr_tickets_added"] += 1
    if dry_run:
        return None
    reg = EventRegistration(
        college_id=ev.college_id,
        event_id=ev.id,
        user_id=user.id,
        status=reg_status,
        answers_json={"source": "demo_enrichment"},
        sheet_notes=note,
        reservation_expires_at=(now + timedelta(hours=2)) if reg_status == "pending_payment" else None,
        amount_paise=ev.price_paise,
        od_marked=od_marked,
        cancelled_at=now if reg_status in ("cancelled", "refunded") else None,
    )
    db.add(reg)
    db.flush()
    if pay_status is not None and ev.price_paise > 0:
        oid = f"order_demo_{order_key or uuid.uuid4().hex[:10]}"
        pid = f"pay_demo_{order_key or uuid.uuid4().hex[:10]}" if pay_status in ("paid", "refunded") else None
        rfid = f"rfnd_demo_{order_key or uuid.uuid4().hex[:10]}" if pay_status == "refunded" else None
        db.add(
            PaymentOrder(
                college_id=ev.college_id,
                registration_id=reg.id,
                user_id=user.id,
                provider="demo_test",
                provider_order_id=oid,
                provider_payment_id=pid,
                amount_paise=ev.price_paise,
                currency="INR",
                status=pay_status,
                refund_id=rfid,
                paid_at=now if pay_status in ("paid", "refunded") else None,
                refunded_at=now if pay_status == "refunded" else None,
            )
        )
        db.flush()
    if issue_qr:
        db.add(
            QrTicket(
                college_id=ev.college_id,
                event_id=ev.id,
                registration_id=reg.id,
                user_id=user.id,
                qr_payload=sign_ticket_payload(reg.id, ev.id, user.id),
                is_revoked=False,
            )
        )
        db.flush()
    return reg


def run_enrichment(db: Session, *, dry_run: bool = True) -> dict:
    set_rls_context(db, is_system=True)
    college = db.query(College).filter(College.slug == COLLEGE_SLUG).first()
    if college is None:
        raise RuntimeError("SNUC college not found.")
    cid = college.id
    now = datetime.now(UTC)

    # All 13 existing accounts (NEVER modified/deleted/reset!)
    admin = _get_user(db, cid, "sruthi25110218@snuchennai.edu.in")
    amrutha = _get_user(db, cid, "amrutha25110431@snuchennai.edu.in")
    neel = _get_user(db, cid, "neel25110424@snuchennai.edu.in")
    hareeni = _get_user(db, cid, "hareeni25110227@snuchennai.edu.in")
    neha = _get_user(db, cid, "neha25110220@snuchennai.edu.in")
    ramesh = _get_user(db, cid, "demo.prof.ramesh@snuchennai.edu.in")
    meera = _get_user(db, cid, "demo.prof.meera@snuchennai.edu.in")
    aarav = _get_user(db, cid, "demo.aarav@snuchennai.edu.in")
    ananya = _get_user(db, cid, "demo.ananya@snuchennai.edu.in")
    pranav = _get_user(db, cid, "demo.pranav@snuchennai.edu.in")
    nikhil = _get_user(db, cid, "demo.nikhil@snuchennai.edu.in")

    c_code = _get_club(db, cid, "demo-coding-dev")
    c_rob = _get_club(db, cid, "robotics-ai-society")
    c_des = _get_club(db, cid, "design-media-guild")

    stats: dict = {
        "dry_run": dry_run,
        "club_roles_added": [],
        "revoked_roles_added": [],
        "vertical_members_added": [],
        "club_applications_added": 0,
        "forum_members_added": 0,
        "chat_messages_added": 0,
        "events_added": [],
        "registrations_added": 0,
        "demo_payments_added": 0,
        "qr_tickets_added": 0,
        "event_scanners_added": 0,
        "attendance_sessions_added": 0,
        "attendance_records_added": 0,
        "attendance_rejections_added": 0,
        "teammate_posts_added": 0,
        "teammate_requests_added": 0,
        "admin_calendar_added": 0,
        "notifications_added": 0,
        "reports_added": 0,
    }

    # 1. Supporting demo club memberships (NEVER touch Amrutha/Neel/Hareeni or Coding Club appointments!)
    def ensure_demo_role(club: Club, user: User, role: str, appointer: User, custom_title: str | None = None, perms: dict | None = None, revoked: bool = False) -> None:
        q = db.query(ClubRole).filter(
            ClubRole.college_id == cid,
            ClubRole.club_id == club.id,
            ClubRole.user_id == user.id,
            ClubRole.role == role,
        )
        if revoked:
            q = q.filter(ClubRole.removed_at.is_not(None))
        else:
            q = q.filter(ClubRole.removed_at.is_(None))
        if q.first() is not None:
            return
        if revoked:
            stats["revoked_roles_added"].append(f"{club.slug}: {user.email} ({role} revoked)")
        else:
            stats["club_roles_added"].append(f"{club.slug}: {user.email} -> {role}")
        if dry_run:
            return
        db.add(
            ClubRole(
                college_id=cid,
                club_id=club.id,
                user_id=user.id,
                role=role,
                custom_title=custom_title,
                permissions_json=perms or {},
                appointed_by_user_id=appointer.id,
                removed_by_user_id=appointer.id if revoked else None,
                removal_reason="Demo edge case: semester rotation ended" if revoked else None,
                removed_at=(now - timedelta(days=10)) if revoked else None,
            )
        )
        db.flush()

    ensure_demo_role(c_rob, nikhil, "member", neel)
    ensure_demo_role(c_des, nikhil, "member", aarav)
    ensure_demo_role(c_des, ananya, "senior_core", ramesh, custom_title="Creative Lead", perms={"create_activity": True})
    # Edge case: revoked historical appointment (grants ZERO active permissions)
    ensure_demo_role(c_des, pranav, "custom", ramesh, custom_title="Former Volunteer Lead", revoked=True)

    # Supporting demo vertical members (Hareeni already active in Perception & Events!)
    for club, tm_name, stu, pos, perms, inviter in (
        (c_rob, "Autonomous Systems", ananya, "vertical_member", {}, neel),
        (c_des, "Visual Storytelling", pranav, "vertical_member", {}, aarav),
    ):
        tm = db.query(ClubTeam).filter(ClubTeam.college_id == cid, ClubTeam.club_id == club.id, ClubTeam.name == tm_name).first()
        if tm is not None:
            exists = db.query(ClubTeamMember).filter(ClubTeamMember.team_id == tm.id, ClubTeamMember.user_id == stu.id).first()
            if exists is None:
                stats["vertical_members_added"].append(f"{club.slug}/{tm_name}: {stu.email} -> {pos}")
                if not dry_run:
                    db.add(
                        ClubTeamMember(
                            team_id=tm.id,
                            user_id=stu.id,
                            college_id=cid,
                            status="accepted",
                            position=pos,
                            permissions_json=perms,
                            invited_by_user_id=inviter.id,
                            responded_at=now - timedelta(days=3),
                        )
                    )
                    db.flush()

    # Incoming club membership applications (for Neel's Coordinator Desk — NOT appointment invitations!)
    for club, applicant, status_val, answers, reviewer, note in (
        (c_rob, pranav, "pending", {"motivation": "Interested in LiDAR perception and ROS 2 navigation."}, None, None),
        (c_des, nikhil, "rejected", {"motivation": "Want to explore print media."}, aarav, "Portfolio sample pending — welcome to reapply next cycle."),
    ):
        ex_app = (
            db.query(ClubApplication)
            .filter(ClubApplication.college_id == cid, ClubApplication.club_id == club.id, ClubApplication.user_id == applicant.id)
            .first()
        )
        if ex_app is None:
            stats["club_applications_added"] += 1
            if not dry_run:
                db.add(
                    ClubApplication(
                        college_id=cid,
                        club_id=club.id,
                        user_id=applicant.id,
                        answers_json=answers,
                        status=status_val,
                        reviewed_by_user_id=reviewer.id if reviewer else None,
                        review_note=note,
                        reviewed_at=(now - timedelta(days=2)) if reviewer else None,
                    )
                )
                db.flush()

    # 2. Forum membership sync (strictly student-only Open Club Forums!) + rich conversations
    # Ensure demo.aarav (Club Head) is in demo-coding-dev Club Faculty Coordination forum
    f_code_fac = _get_forum(db, cid, c_code.id, "faculty_coordinators")
    if f_code_fac:
        _ensure_forum_member(db, f_code_fac, aarav.id, "member", dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_code_fac, aarav, "code_fac_aarav_1", "Updated the Buildathon checklist — Ananya is confirmed for QR check-in duty.", now - timedelta(days=1, hours=4), dry_run=dry_run, stats=stats)

    f_code_org = _get_forum(db, cid, c_code.id, "organizing")
    if f_code_org:
        _ensure_msg(db, f_code_org, aarav, "code_org_1", "Let's finalize room allocation for Buildathon 2027 mentors by Thursday.", now - timedelta(days=2), dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_code_org, ananya, "code_org_2", "Power strips and Wi-Fi backup list are ready for Innovation Arena.", now - timedelta(days=1, hours=20), dry_run=dry_run, stats=stats)

    f_code_web = _get_forum(db, cid, c_code.id, "team", team_name="Web Engineering")
    if f_code_web:
        _ensure_msg(db, f_code_web, ananya, "code_web_1", "Registration microsite QA complete; mobile viewport looks crisp.", now - timedelta(days=1, hours=10), dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_code_web, pranav, "code_web_2", "Uploaded the FAQ markdown and event poster assets.", now - timedelta(days=1, hours=6), dry_run=dry_run, stats=stats)

    f_code_mob = _get_forum(db, cid, c_code.id, "team", team_name="Mobile & Cloud")
    if f_code_mob:
        _ensure_msg(db, f_code_mob, ananya, "code_mob_1", "Reminder: cloud lab sandbox quotas reset Sunday evening.", now - timedelta(days=1), dry_run=dry_run, stats=stats)

    # College-wide Administrator Coordination Forum
    f_adm = _get_forum(db, cid, None, "college_faculty")
    if f_adm:
        _ensure_msg(db, f_adm, admin, "adm_1", "Welcome Dr. Amrutha! Please share Robotics & AI Society's upcoming event dates for the campus calendar.", now - timedelta(hours=18), dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_adm, amrutha, "adm_2", "Shared Neural Nexus, Autonomous Systems Showcase, and Robotics Innovation Day — all aligned with lab slots.", now - timedelta(hours=12), dry_run=dry_run, stats=stats)

    # Robotics & AI Society Forums
    f_rob_open = _get_forum(db, cid, c_rob.id, "general")
    if f_rob_open:
        _ensure_forum_member(db, f_rob_open, hareeni.id, "member", dry_run=dry_run, stats=stats)
        _ensure_forum_member(db, f_rob_open, nikhil.id, "member", dry_run=dry_run, stats=stats)
        _ensure_forum_member(db, f_rob_open, pranav.id, "member", dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_rob_open, neel, "rob_open_1", "Welcome to the Robotics & AI Society Open Forum! Open to all SNUC students — no club membership needed.", now - timedelta(days=2), dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_rob_open, nikhil, "rob_open_2", "Will Neural Nexus cover PyTorch basics before diving into fine-tuning?", now - timedelta(days=1, hours=14), dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_rob_open, neel, "rob_open_3", "Yes! First 45 minutes are hands-on PyTorch tensors and training loops.", now - timedelta(days=1, hours=12), dry_run=dry_run, stats=stats)

    f_rob_fac = _get_forum(db, cid, c_rob.id, "faculty_coordinators")
    if f_rob_fac:
        _ensure_msg(db, f_rob_fac, amrutha, "rob_fac_1", "Seminar Hall B is confirmed for Neural Nexus. Please publish registration deadline 24h before start.", now - timedelta(days=2, hours=2), dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_rob_fac, neel, "rob_fac_2", "Done ma'am! Assigning Hareeni from Perception & Events for QR check-in duty on event day.", now - timedelta(days=1, hours=16), dry_run=dry_run, stats=stats)

    f_rob_mem = _get_forum(db, cid, c_rob.id, "club_members")
    if f_rob_mem:
        _ensure_forum_member(db, f_rob_mem, nikhil.id, "member", dry_run=dry_run, stats=stats)
        _ensure_forum_member(db, f_rob_mem, ananya.id, "member", dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_rob_mem, neel, "rob_mem_1", "Club kit inventory check happens Friday 4 PM in Robotics Lab 104.", now - timedelta(days=1, hours=9), dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_rob_mem, hareeni, "rob_mem_2", "Count me in — I'll bring the calibrated stereo camera rigs.", now - timedelta(days=1, hours=7), dry_run=dry_run, stats=stats)

    f_rob_stu = _get_forum(db, cid, c_rob.id, "student_coordinators")
    if f_rob_stu:
        _ensure_msg(db, f_rob_stu, neel, "rob_stu_1", "Leadership checklist: confirm mentor roster, backup battery packs, and OD list before Showcase.", now - timedelta(hours=20), dry_run=dry_run, stats=stats)

    f_rob_org = _get_forum(db, cid, c_rob.id, "organizing")
    if f_rob_org:
        _ensure_forum_member(db, f_rob_org, ananya.id, "member", dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_rob_org, neel, "rob_org_1", "Perception & Events owns registration desk and QR check-in; Autonomous Systems runs demo track.", now - timedelta(hours=15), dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_rob_org, hareeni, "rob_org_2", "Acknowledged! Scanner duty is visible in my app for Neural Nexus and Showcase.", now - timedelta(hours=10), dry_run=dry_run, stats=stats)

    f_rob_per = _get_forum(db, cid, c_rob.id, "team", team_name="Perception & Events")
    if f_rob_per:
        _ensure_msg(db, f_rob_per, hareeni, "rob_per_1", "Printed desk signage and tested the camera QR flow on sample tickets.", now - timedelta(hours=8), dry_run=dry_run, stats=stats)

    f_rob_auto = _get_forum(db, cid, c_rob.id, "team", team_name="Autonomous Systems")
    if f_rob_auto:
        _ensure_forum_member(db, f_rob_auto, ananya.id, "member", dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_rob_auto, ananya, "rob_auto_1", "ROS 2 Nav2 simulation passes obstacle avoidance benchmark cleanly.", now - timedelta(hours=14), dry_run=dry_run, stats=stats)

    # Design & Media Guild Forums
    f_des_open = _get_forum(db, cid, c_des.id, "general")
    if f_des_open:
        _ensure_forum_member(db, f_des_open, nikhil.id, "member", dry_run=dry_run, stats=stats)
        _ensure_forum_member(db, f_des_open, ananya.id, "member", dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_des_open, aarav, "des_open_1", "Welcome to Design & Media Guild Open Forum! Share palettes, posters, and Figma critiques.", now - timedelta(days=2), dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_des_open, ananya, "des_open_2", "DesignVerse UI/UX Sprint brief drops 24 hours before kickoff!", now - timedelta(days=1, hours=5), dry_run=dry_run, stats=stats)

    f_des_fac = _get_forum(db, cid, c_des.id, "faculty_coordinators")
    if f_des_fac:
        _ensure_msg(db, f_des_fac, ramesh, "des_fac_1", "Design Studio 201 is approved for DesignVerse. Ensure student-only Open Forum stays moderated by Aarav.", now - timedelta(days=2, hours=1), dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_des_fac, meera, "des_fac_2", "Reviewed the photography walk attendance sheet and OD list — looks accurate.", now - timedelta(days=1, hours=11), dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_des_fac, aarav, "des_fac_3", "Thanks Dr. Ramesh and Dr. Meera! Brand Identity Bootcamp registrations closed cleanly on schedule.", now - timedelta(hours=16), dry_run=dry_run, stats=stats)

    f_des_mem = _get_forum(db, cid, c_des.id, "club_members")
    if f_des_mem:
        _ensure_forum_member(db, f_des_mem, nikhil.id, "member", dry_run=dry_run, stats=stats)
        _ensure_forum_member(db, f_des_mem, ananya.id, "member", dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_des_mem, aarav, "des_mem_1", "Weekly critique starts Saturday 10 AM — bring 2 poster iterations.", now - timedelta(hours=19), dry_run=dry_run, stats=stats)

    f_des_stu = _get_forum(db, cid, c_des.id, "student_coordinators")
    if f_des_stu:
        _ensure_msg(db, f_des_stu, aarav, "des_stu_1", "Next draft schedule: finalize summer zine theme before exams.", now - timedelta(hours=17), dry_run=dry_run, stats=stats)

    f_des_org = _get_forum(db, cid, c_des.id, "organizing")
    if f_des_org:
        _ensure_forum_member(db, f_des_org, pranav.id, "member", dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_des_org, pranav, "des_org_1", "Camera batteries and tripods booked for the next campus shoot.", now - timedelta(hours=13), dry_run=dry_run, stats=stats)

    f_des_vis = _get_forum(db, cid, c_des.id, "team", team_name="Visual Storytelling")
    if f_des_vis:
        _ensure_forum_member(db, f_des_vis, pranav.id, "member", dry_run=dry_run, stats=stats)
        _ensure_msg(db, f_des_vis, pranav, "des_vis_1", "Curated 18 shots from Editorial Photography Walk for the gallery reel.", now - timedelta(hours=9), dry_run=dry_run, stats=stats)

    # 3. Events across all 3 clubs (zero duplicates, preserving all 3 existing Coding Club events!)
    ev_specs = [
        (
            c_rob,
            neel,
            {
                "title": "Neural Nexus: AI & ML Workshop",
                "description": "Hands-on PyTorch, embeddings, and model deployment workshop with live GPU demos.",
                "category": "Workshop",
                "venue": "Seminar Hall B",
                "start_at": now + timedelta(days=6),
                "end_at": now + timedelta(days=6, hours=3),
                "reg_close_at": now + timedelta(days=5),
                "capacity": 40,
                "price_paise": 19900,
                "od_eligible": True,
                "is_published": True,
                "tags": ["ai", "ml", "pytorch", "paid"],
            },
        ),
        (
            c_rob,
            neel,
            {
                "title": "Autonomous Systems Showcase",
                "description": "Live rover navigation, LiDAR mapping, and student bot demonstrations.",
                "category": "Activity",
                "venue": "Robotics Lab 104",
                "start_at": now + timedelta(days=10),
                "end_at": now + timedelta(days=10, hours=3),
                "reg_close_at": now + timedelta(days=9),
                "capacity": 30,
                "price_paise": 0,
                "od_eligible": True,
                "is_published": True,
                "tags": ["robotics", "ros2", "free"],
            },
        ),
        (
            c_rob,
            amrutha,
            {
                "title": "Robotics Innovation Day",
                "description": "Inter-department robotics seminar, lightning talks, and hardware showcase.",
                "category": "Seminar",
                "venue": "Main Auditorium",
                "start_at": now + timedelta(days=14),
                "end_at": now + timedelta(days=14, hours=4),
                "reg_close_at": now + timedelta(days=13),
                "capacity": 50,
                "price_paise": 24900,
                "od_eligible": True,
                "is_published": True,
                "is_team_event": True,
                "team_min_size": 2,
                "team_max_size": 4,
                "conflict_override_reason": "Approved by Dean for inter-club showcase slot during TechNova week.",
                "tags": ["robotics", "innovation", "team", "paid"],
            },
        ),
        (
            c_rob,
            neel,
            {
                "title": "PID Control Lab Prep",
                "description": "Draft session outline for closed-loop motor tuning before mid-sem showcase.",
                "category": "Activity",
                "venue": "Robotics Lab 104",
                "start_at": now + timedelta(days=18),
                "end_at": now + timedelta(days=18, hours=2),
                "reg_close_at": now + timedelta(days=17),
                "capacity": 25,
                "price_paise": 0,
                "od_eligible": False,
                "is_published": False,
                "tags": ["draft", "controls"],
            },
        ),
        (
            c_des,
            aarav,
            {
                "title": "DesignVerse: UI/UX Sprint",
                "description": "Rapid product design sprint covering wireframing, prototyping, and usability critiques.",
                "category": "Cultural",
                "venue": "Design Studio 201",
                "start_at": now + timedelta(days=8),
                "end_at": now + timedelta(days=8, hours=4),
                "reg_close_at": now + timedelta(days=7),
                "capacity": 35,
                "price_paise": 14900,
                "od_eligible": True,
                "is_published": True,
                "tags": ["design", "figma", "uiux", "paid"],
            },
        ),
        (
            c_des,
            aarav,
            {
                "title": "Editorial Photography Walk",
                "description": "Completed golden-hour campus photography walk with post-processing review.",
                "category": "Activity",
                "venue": "Campus Courtyard",
                "start_at": now - timedelta(days=5),
                "end_at": now - timedelta(days=5, hours=-3),
                "reg_close_at": now - timedelta(days=6),
                "capacity": 15,
                "price_paise": 0,
                "od_eligible": True,
                "is_published": True,
                "tags": ["photography", "completed"],
            },
        ),
        (
            c_des,
            ramesh,
            {
                "title": "Brand Identity Bootcamp",
                "description": "Typography, grid systems, and brand voice workshop (registration deadline closed).",
                "category": "Seminar",
                "venue": "Media Lab 108",
                "start_at": now + timedelta(days=2),
                "end_at": now + timedelta(days=2, hours=3),
                "reg_close_at": now - timedelta(days=1),
                "capacity": 25,
                "price_paise": 9900,
                "od_eligible": True,
                "is_published": True,
                "tags": ["branding", "deadline-passed"],
            },
        ),
        (
            c_code,
            ramesh,
            {
                "title": "Cloud Native Architectures Lab",
                "description": "Draft workshop covering containers, observability, and zero-downtime rollouts.",
                "category": "Technical",
                "venue": "Lab 304",
                "start_at": now + timedelta(days=20),
                "end_at": now + timedelta(days=20, hours=3),
                "reg_close_at": now + timedelta(days=19),
                "capacity": 30,
                "price_paise": 0,
                "od_eligible": True,
                "is_published": False,
                "tags": ["cloud", "draft"],
            },
        ),
    ]
    created_evs: dict[str, Event | None] = {}
    for club, creator, spec in ev_specs:
        created_evs[spec["title"]] = _ensure_event(
            db, college_id=cid, club=club, creator=creator, spec=spec, dry_run=dry_run, stats=stats
        )

    # 4. Registrations, demo_test payments (paid / pending / failed / refunded), QR tickets, scanners, attendance & OD
    ev_nn = created_evs["Neural Nexus: AI & ML Workshop"]
    ev_auto = created_evs["Autonomous Systems Showcase"]
    ev_dv = created_evs["DesignVerse: UI/UX Sprint"]
    ev_photo = created_evs["Editorial Photography Walk"]
    ev_brand = created_evs["Brand Identity Bootcamp"]

    if ev_nn is not None or dry_run:
        if ev_nn is not None:
            _ensure_reg_and_demo_payment(db, ev=ev_nn, user=nikhil, reg_status="confirmed", pay_status="paid", issue_qr=True, order_key="nn_nikhil", now=now, dry_run=dry_run, stats=stats)
            _ensure_reg_and_demo_payment(db, ev=ev_nn, user=pranav, reg_status="pending_payment", pay_status="created", issue_qr=False, order_key="nn_pranav", note="Demo pending payment scenario", now=now, dry_run=dry_run, stats=stats)
            _ensure_reg_and_demo_payment(db, ev=ev_nn, user=ananya, reg_status="cancelled", pay_status="failed", issue_qr=False, order_key="nn_ananya", note="Demo failed payment scenario", now=now, dry_run=dry_run, stats=stats)
            ex_sc = db.query(EventScanner).filter(EventScanner.event_id == ev_nn.id, EventScanner.user_id == hareeni.id, EventScanner.revoked_at.is_(None)).first()
            if ex_sc is None:
                stats["event_scanners_added"] += 1
                if not dry_run:
                    db.add(EventScanner(college_id=cid, event_id=ev_nn.id, user_id=hareeni.id, assigned_by_user_id=neel.id))
                    db.flush()
        else:
            stats["registrations_added"] += 3
            stats["demo_payments_added"] += 3
            stats["qr_tickets_added"] += 1
            stats["event_scanners_added"] += 1

    if ev_auto is not None or dry_run:
        if ev_auto is not None:
            _ensure_reg_and_demo_payment(db, ev=ev_auto, user=nikhil, reg_status="confirmed", issue_qr=True, now=now, dry_run=dry_run, stats=stats)
            ex_sc2 = db.query(EventScanner).filter(EventScanner.event_id == ev_auto.id, EventScanner.user_id == hareeni.id, EventScanner.revoked_at.is_(None)).first()
            if ex_sc2 is None:
                stats["event_scanners_added"] += 1
                if not dry_run:
                    db.add(EventScanner(college_id=cid, event_id=ev_auto.id, user_id=hareeni.id, assigned_by_user_id=neel.id))
                    db.flush()
        else:
            stats["registrations_added"] += 1
            stats["qr_tickets_added"] += 1
            stats["event_scanners_added"] += 1

    if ev_dv is not None or dry_run:
        if ev_dv is not None:
            _ensure_reg_and_demo_payment(db, ev=ev_dv, user=ananya, reg_status="confirmed", pay_status="paid", issue_qr=True, order_key="dv_ananya", now=now, dry_run=dry_run, stats=stats)
            _ensure_reg_and_demo_payment(db, ev=ev_dv, user=pranav, reg_status="refunded", pay_status="refunded", issue_qr=False, order_key="dv_pranav", note="Demo refunded payment scenario", now=now, dry_run=dry_run, stats=stats)
        else:
            stats["registrations_added"] += 2
            stats["demo_payments_added"] += 2
            stats["qr_tickets_added"] += 1

    if ev_brand is not None or dry_run:
        if ev_brand is not None:
            _ensure_reg_and_demo_payment(db, ev=ev_brand, user=ananya, reg_status="confirmed", pay_status="paid", issue_qr=True, order_key="brand_ananya", note="Registered before deadline closed", now=now, dry_run=dry_run, stats=stats)
        else:
            stats["registrations_added"] += 1
            stats["demo_payments_added"] += 1
            stats["qr_tickets_added"] += 1

    if ev_photo is not None or dry_run:
        if ev_photo is not None:
            reg_photo = _ensure_reg_and_demo_payment(db, ev=ev_photo, user=nikhil, reg_status="confirmed", od_marked=True, issue_qr=True, now=now, dry_run=dry_run, stats=stats)
            if reg_photo is not None:
                sess = db.query(AttendanceSession).filter(AttendanceSession.event_id == ev_photo.id, AttendanceSession.name == "Courtyard Check-in").first()
                if sess is None:
                    stats["attendance_sessions_added"] += 1
                    if not dry_run:
                        sess = AttendanceSession(college_id=cid, event_id=ev_photo.id, name="Courtyard Check-in", is_open=False, created_by_user_id=aarav.id, closed_at=now - timedelta(days=5))
                        db.add(sess)
                        db.flush()
                if sess is not None:
                    rec = db.query(AttendanceRecord).filter(AttendanceRecord.session_id == sess.id, AttendanceRecord.registration_id == reg_photo.id).first()
                    if rec is None:
                        stats["attendance_records_added"] += 1
                        if not dry_run:
                            db.add(AttendanceRecord(college_id=cid, session_id=sess.id, registration_id=reg_photo.id, scanned_by_user_id=aarav.id, method="qr"))
                            db.flush()
                    rej = db.query(AttendanceRejection).filter(AttendanceRejection.session_id == sess.id, AttendanceRejection.reason == "Invalid or tampered QR ticket signature").first()
                    if rej is None:
                        stats["attendance_rejections_added"] += 1
                        if not dry_run:
                            db.add(AttendanceRejection(college_id=cid, event_id=ev_photo.id, session_id=sess.id, scanned_by_user_id=aarav.id, reason="Invalid or tampered QR ticket signature"))
                            db.flush()
        else:
            stats["registrations_added"] += 1
            stats["qr_tickets_added"] += 1
            stats["attendance_sessions_added"] += 1
            stats["attendance_records_added"] += 1
            stats["attendance_rejections_added"] += 1

    # 5. Teammate Finder posts & request
    ev_inn = created_evs["Robotics Innovation Day"]
    for title_txt, ev_obj, poster, skills, looking_txt, max_sz, requester in (
        (
            "ROS 2 & Vision Teammates Needed",
            ev_inn,
            nikhil,
            ["ROS 2", "Python", "Computer Vision"],
            "Looking for 2 teammates for Robotics Innovation Day hardware demo.",
            4,
            pranav,
        ),
        (
            "UI/UX Partner for DesignVerse",
            ev_dv,
            pranav,
            ["Figma", "Prototyping", "Copywriting"],
            "Seeking a visual designer for DesignVerse UI/UX Sprint.",
            2,
            nikhil,
        ),
    ):
        ex_tp = db.query(TeammatePost).filter(TeammatePost.college_id == cid, TeammatePost.title == title_txt).first()
        if ex_tp is None:
            stats["teammate_posts_added"] += 1
            stats["teammate_requests_added"] += 1
            if not dry_run:
                tp = TeammatePost(
                    college_id=cid,
                    user_id=poster.id,
                    event_id=ev_obj.id if ev_obj else None,
                    title=title_txt,
                    looking_for=looking_txt,
                    skills_json=skills,
                    max_team_size=max_sz,
                    is_open=True,
                )
                db.add(tp)
                db.flush()
                db.add(
                    TeammateRequest(
                        college_id=cid,
                        post_id=tp.id,
                        requester_user_id=requester.id,
                        note=f"Interested in teaming up for {title_txt}!",
                        status="pending",
                    )
                )
                db.flush()

    # 6. Admin Calendar Entries
    for title_txt, desc_txt, loc_txt, days_off, cat_txt in (
        ("Mid-Semester Club Review", "Review event attendance, OD lists, and upcoming budgets across all three clubs.", "Admin Boardroom", 4, "meeting"),
        ("TechNova Safety Briefing", "Venue safety and QR scanner coordination briefing for participating clubs.", "Main Auditorium", 9, "briefing"),
    ):
        if db.query(AdminCalendarEntry).filter(AdminCalendarEntry.college_id == cid, AdminCalendarEntry.title == title_txt).first() is None:
            stats["admin_calendar_added"] += 1
            if not dry_run:
                db.add(
                    AdminCalendarEntry(
                        college_id=cid,
                        owner_user_id=admin.id,
                        title=title_txt,
                        description=desc_txt,
                        location=loc_txt,
                        category=cat_txt,
                        start_at=now + timedelta(days=days_off),
                        end_at=now + timedelta(days=days_off, hours=1),
                    )
                )
                db.flush()

    # 7. Notifications (role-relevant, realistic, clearly tied to existing entities)
    notif_specs = [
        (amrutha, "event_update", "Robotics & AI Society: 3 events live", "Neural Nexus, Autonomous Systems Showcase, and Robotics Innovation Day are active on your overview."),
        (neel, "club_update", "New membership application pending", "Pranav Reddy applied to join Robotics & AI Society. Review it in your Coordinator Desk."),
        (hareeni, "event_scanner_duty", "QR Check-In Duty: Neural Nexus", "You are assigned QR scanning duty for Neural Nexus: AI & ML Workshop and Autonomous Systems Showcase."),
        (admin, "admin_calendar", "Upcoming: Mid-Semester Club Review", "Scheduled in 4 days at Admin Boardroom."),
        (neha, "campus_announcement", "Three active clubs live at SNUC", "Explore Coding & Development Club, Robotics & AI Society, and Design & Media Guild."),
        (nikhil, "event_booking", "OD marked: Editorial Photography Walk", "Your verified attendance recorded OD eligibility for Editorial Photography Walk."),
        (ananya, "event_update", "Payment failed (demo): Neural Nexus", "Your demo payment attempt did not complete; registration was cancelled safely."),
        (pranav, "event_update", "Refund processed (demo): DesignVerse", "Your demo_test payment for DesignVerse: UI/UX Sprint has been marked refunded."),
    ]
    for recipient, cat, title_n, body_n in notif_specs:
        if db.query(Notification).filter(Notification.college_id == cid, Notification.user_id == recipient.id, Notification.title == title_n).first() is None:
            stats["notifications_added"] += 1
            if not dry_run:
                db.add(
                    Notification(
                        college_id=cid,
                        user_id=recipient.id,
                        category=cat,
                        title=title_n,
                        body=body_n,
                        data_json={"source": "demo_enrichment"},
                    )
                )
                db.flush()

    # 8. One clearly labelled open demo report for Founder Dashboard (targets demo account only!)
    demo_report_reason = "[DEMO REPORT] Sample moderation item"
    if db.query(Report).filter(Report.reason == demo_report_reason).first() is None:
        stats["reports_added"] += 1
        if not dry_run:
            db.add(
                Report(
                    college_id=cid,
                    reporter_user_id=nikhil.id,
                    target_type="user",
                    target_id=pranav.id,
                    reason=demo_report_reason,
                    details="Sample open report targeting a demo account for Founder Dashboard review.",
                    status="open",
                )
            )
            db.flush()

    if not dry_run:
        db.commit()
    return stats


def main() -> int:
    parser = argparse.ArgumentParser(description="CampusLine Demo Enrichment (dry-run by default)")
    parser.add_argument("--apply", action="store_true", help="Write demo enrichment rows.")
    parser.add_argument("--confirm-live", action="store_true", help="Explicit confirmation required with --apply.")
    args = parser.parse_args()

    if args.apply and not args.confirm_live:
        print("Refusing to write without --confirm-live.", file=sys.stderr)
        return 2

    settings = get_settings()
    url = settings.database_migration_url
    if "lifelens" in url.lower():
        raise RuntimeError("Refusing to touch lifelens database.")

    eng = create_engine(url, future=True)
    with eng.connect() as conn:
        if conn.execute(text("SELECT current_database()")).scalar() == "lifelens":
            raise RuntimeError("Refusing to touch lifelens database.")

    SessionMaker = sessionmaker(bind=eng, future=True)
    with SessionMaker() as db:
        result = run_enrichment(db, dry_run=not args.apply)
        print(result)
    eng.dispose()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
