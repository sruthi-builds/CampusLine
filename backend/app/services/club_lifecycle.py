"""Authoritative club lifecycle, approval, and 3-condition visibility state machine."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models.stage2 import Club, ClubRole, ClubRoleInvitation, ClubTeam
from app.services.audit import notify_user, write_audit


def evaluate_club_lifecycle(db: Session, club: Club) -> dict[str, object]:
    """Compute coordinator approval, club-head acceptance, vertical config, and visibility."""
    active_coords = (
        db.query(func.count(ClubRole.id))
        .filter(
            ClubRole.club_id == club.id,
            ClubRole.college_id == club.college_id,
            ClubRole.role == "faculty_coordinator",
            ClubRole.removed_at.is_(None),
        )
        .scalar()
        or 0
    )
    pending_coords = (
        db.query(func.count(ClubRoleInvitation.id))
        .filter(
            ClubRoleInvitation.club_id == club.id,
            ClubRoleInvitation.college_id == club.college_id,
            ClubRoleInvitation.role == "faculty_coordinator",
            ClubRoleInvitation.status == "pending",
        )
        .scalar()
        or 0
    )
    declined_or_expired_coords = (
        db.query(func.count(ClubRoleInvitation.id))
        .filter(
            ClubRoleInvitation.club_id == club.id,
            ClubRoleInvitation.college_id == club.college_id,
            ClubRoleInvitation.role == "faculty_coordinator",
            ClubRoleInvitation.status.in_(("declined", "expired")),
        )
        .scalar()
        or 0
    )

    active_heads = (
        db.query(func.count(ClubRole.id))
        .filter(
            ClubRole.club_id == club.id,
            ClubRole.college_id == club.college_id,
            ClubRole.role == "club_head",
            ClubRole.removed_at.is_(None),
        )
        .scalar()
        or 0
    )
    pending_heads = (
        db.query(func.count(ClubRoleInvitation.id))
        .filter(
            ClubRoleInvitation.club_id == club.id,
            ClubRoleInvitation.college_id == club.college_id,
            ClubRoleInvitation.role == "club_head",
            ClubRoleInvitation.status == "pending",
        )
        .scalar()
        or 0
    )
    vertical_count = (
        db.query(func.count(ClubTeam.id))
        .filter(
            ClubTeam.club_id == club.id,
            ClubTeam.college_id == club.college_id,
        )
        .scalar()
        or 0
    )

    coordinator_approved = active_coords >= 1
    heads_accepted = active_heads >= 1 and pending_heads == 0
    verticals_configured = (club.verticals_configured_at is not None) and (vertical_count >= 1)
    eligible_for_visibility = coordinator_approved and heads_accepted and verticals_configured

    return {
        "active_coordinators": active_coords,
        "pending_coordinators": pending_coords,
        "declined_or_expired_coordinators": declined_or_expired_coords,
        "coordinator_approved": coordinator_approved,
        "active_heads": active_heads,
        "pending_heads": pending_heads,
        "heads_accepted": heads_accepted,
        "vertical_count": vertical_count,
        "verticals_configured": verticals_configured,
        "eligible_for_visibility": eligible_for_visibility,
    }


def sync_club_lifecycle_and_visibility(
    db: Session,
    club: Club,
    *,
    actor_user_id: UUID | None = None,
) -> dict[str, object]:
    """Synchronize club.approval_status and club.is_active from authoritative DB state."""
    db.flush()
    state = evaluate_club_lifecycle(db, club)

    prev_approval = club.approval_status
    prev_active = club.is_active

    if club.legacy_visibility_exempt:
        if not prev_active:
            club.legacy_visibility_exempt = False
        elif state["eligible_for_visibility"]:
            club.legacy_visibility_exempt = False
            club.approval_status = "approved"
            club.is_active = True
            write_audit(
                db,
                action="club.legacy_exemption_graduated",
                entity_type="club",
                entity_id=club.id,
                actor_user_id=actor_user_id,
                college_id=club.college_id,
                metadata={"club_name": club.name},
            )
        else:
            return state

    if state["coordinator_approved"]:
        club.approval_status = "approved"
    elif state["pending_coordinators"] == 0 and state["declined_or_expired_coordinators"] > 0:
        club.approval_status = "rejected"
    else:
        club.approval_status = "pending_approval"

    if prev_approval != "approved" and club.approval_status == "approved":
        notify_user(
            db,
            user_id=club.created_by_user_id,
            college_id=club.college_id,
            category="club_approval",
            title=f"Coordinator Approved: {club.name}",
            body=f"Faculty coordinator accepted for {club.name}. You may now invite student club heads.",
            data={"club_id": str(club.id), "approval_status": "approved"},
        )
        write_audit(
            db,
            action="club.approved",
            entity_type="club",
            entity_id=club.id,
            actor_user_id=actor_user_id,
            college_id=club.college_id,
            metadata={"club_name": club.name},
        )
    elif prev_approval != "rejected" and club.approval_status == "rejected":
        notify_user(
            db,
            user_id=club.created_by_user_id,
            college_id=club.college_id,
            category="club_approval",
            title=f"Coordinator Declined: {club.name}",
            body=f"The faculty coordinator invitation for {club.name} was declined or expired. Assign a replacement coordinator.",
            data={"club_id": str(club.id), "approval_status": "rejected"},
        )
        write_audit(
            db,
            action="club.approval_rejected",
            entity_type="club",
            entity_id=club.id,
            actor_user_id=actor_user_id,
            college_id=club.college_id,
            metadata={"club_name": club.name},
        )

    if state["eligible_for_visibility"]:
        club.is_active = True
    elif not prev_active or not state["coordinator_approved"]:
        club.is_active = False

    if not prev_active and club.is_active:
        notify_user(
            db,
            user_id=club.created_by_user_id,
            college_id=club.college_id,
            category="club_visibility",
            title=f"Club Now Live: {club.name}",
            body=f"{club.name} has completed coordinator approval, club-head acceptance, and vertical setup, and is now visible across the college.",
            data={"club_id": str(club.id), "is_active": True},
        )
        write_audit(
            db,
            action="club.activated",
            entity_type="club",
            entity_id=club.id,
            actor_user_id=actor_user_id,
            college_id=club.college_id,
            metadata={"club_name": club.name},
        )

    return state
