# Stage 2 Shared API Contracts & Authorization Rules

**Status:** Frozen Phase 0 contract (`chore/shared-foundation`).  
**API Prefix:** `/api/v1`  
**Database dependency:** Stage 2A migration `0002_stage2_clubs` (do not create `0003` on feature branches).

---

## 1. Shared Conventions

- **Authentication:** Bearer JWT validated against live `user_sessions` + authoritative DB `users.role`, `users.status`, and `users.college_id` (`app/api/deps.py`).
- **Role Guards (`app/api/deps.py`):**
  - `require_active_user` — any active user (`student`, `faculty_mgmt`, `founder`).
  - `require_college_member` — active `student` or `faculty_mgmt` with non-NULL `college_id`.
  - `require_student` — active `student` with non-NULL `college_id`.
  - `require_faculty_mgmt` — active `faculty_mgmt` with non-NULL `college_id`.
  - `require_founder` — active `founder`.
- **Timestamps:** Stored in UTC and serialized as ISO-8601 UTC (`Z`). UI converts to `user.college.timezone`.
- **Pagination:** `?limit=50&offset=0` (max `limit=100`). Response shape: `{ "items": [...], "total": int, "limit": int, "offset": int }`.
- **Errors:** `{ "detail": "<message>" }`
  - `401` missing/invalid/expired/revoked session
  - `403` wrong role, missing club capability, advisor mutation attempt, service-layer `assert_empty_permissions_json()` rejection
  - `404` resource not found **or** belongs to another college (never leak cross-college existence)
  - `409` duplicate slug, duplicate active role, duplicate pending application, already a member, sole active faculty coordinator attempting to leave, invalid status transition
  - `422` Pydantic request validation error (including non-empty `permissions_json` on `ClubRoleAppointRequest`, invalid `ticket_color` hex format, or oversized `application_form_json` / `answers_json`)

---

## 2. Club Authorization Matrix (`app/services/club_authz.py`)

- `custom_title` (e.g., `"President"`, `"Secretary"`, `"Club Head"`) is **display-only** and NEVER grants permissions.
- `permissions_json` MUST remain **`{}`** for all roles (enforced by Pydantic, `assert_empty_permissions_json()`, and PostgreSQL check constraint `ck_club_roles_permissions_empty_allowlist`).
- **Advisor is strictly read-only** (`view_private` only).
- **Student coordinators** receive **only** the explicitly approved capabilities below.
- **Founders** do NOT have unrestricted access to private club endpoints (`require_club_read_private` / `require_club_capability` reject founders with `403`). Only `get_club_for_founder_recovery()` is permitted, strictly for stuck-coordinator reassignment. *(Note: Stage 2A RLS policies in `0002_stage2_clubs.py` currently allow `app.is_founder = 'true'`, so `club_authz.py` is the authoritative application-layer founder boundary until a future reviewed migration narrows the RLS policies.)*
- **Canonical role alignment:** `get_active_roles()` joins `users` to enforce `User.status == 'active'` and role compatibility (`faculty_coordinator`/`advisor` → `faculty_mgmt`; `student_coordinator`/`member` → `student`).
- **Sole faculty coordinator protection:** Before removing a `faculty_coordinator`, call `assert_not_sole_faculty_coordinator()` inside the same transaction (`SELECT ... FOR UPDATE` on `club_roles` only — avoiding row locks on `users` — and verifying at least one other remaining coordinator is an **active** `faculty_mgmt` user).

| Capability | `faculty_coordinator` | `advisor` | `student_coordinator` | `member` | `founder` |
|---|:---:|:---:|:---:|:---:|:---:|
| `view_private` | Yes | Yes (RO) | Yes | No | **No** |
| `review_applications` | Yes | No | Yes | No | **No** |
| `manage_events` | Yes | No | Yes | No | **No** |
| `manage_forums` | Yes | No | Yes | No | **No** |
| `scan_qr` | Yes | No | Yes | No | **No** |
| `edit_club` | Yes | No | No | No | **No** |
| `manage_student_coords` | Yes | No | No | No | **No** |
| `manage_faculty_roles` | Yes | No | No | No | **No** |
| `toggle_payments` | Yes | No | No | No | **No** |
| `initiate_handover` | Yes | No | No | No | **No** |
| Recovery reassign (`founder_clubs.py`) | No | No | No | No | **Yes (only)** |

---

## 3. Workstream A — Student Clubs Router (`backend/app/api/student_clubs.py`)

Owned exclusively by `feature/student-work`. Stub prefix: `/clubs`.

| Method & Path | Guard | Response | Notes |
|---|---|---|---|
| `GET /clubs` | `require_college_member` | `PageOut[ClubSummaryOut]` | Query: `q`, `category`, `following_only`, `member_only`, `limit`, `offset`. Recently visited first. |
| `GET /clubs/{club_id}` | `require_college_member` | `ClubDetailOut` | Cross-college → `404`. `is_following` separate from `my_roles`. |
| `POST /clubs/{club_id}/visit` | `require_college_member` | `ClubVisitOut` | Upserts `club_visits`. |
| `POST /clubs/{club_id}/follow` | `require_college_member` | `ClubFollowOut` | Idempotent. Never creates a `club_roles` row. |
| `DELETE /clubs/{club_id}/follow` | `require_college_member` | `ClubFollowOut` | Idempotent. |
| `POST /clubs/{club_id}/applications` | `require_student` | `201 ClubApplicationOut` | `409` if already active member or pending application exists. |
| `GET /clubs/my/applications` | `require_student` | `PageOut[ClubApplicationOut]` | Caller's own applications only. |
| `DELETE /clubs/{club_id}/applications/{app_id}` | `require_student` | `ClubApplicationOut` | Sets `status="withdrawn"`. `404` if not found or not owner (avoids leaking application existence); `409` if owner and not pending. |
| `GET /clubs/my/memberships` | `require_college_member` | `ClubRoleOut[]` | Active memberships/roles for caller. |

---

## 4. Workstream B — Management Clubs Router (`backend/app/api/manage_clubs.py`)

Owned exclusively by `feature/faculty-management`. Stub prefix: `/manage/clubs`.

| Method & Path | Guard / Capability | Response | Notes |
|---|---|---|---|
| `POST /manage/clubs` | `require_faculty_mgmt` | `201 ClubDetailOut` | Atomically creates club + creator's `faculty_coordinator` role. |
| `PATCH /manage/clubs/{club_id}` | `EDIT_CLUB` | `ClubDetailOut` | Faculty coordinator only. |
| `PATCH /manage/clubs/{club_id}/payments` | `TOGGLE_PAYMENTS` | `{club_id, payments_disabled}` | Faculty coordinator only + audit log. |
| `GET /manage/clubs/{club_id}/members` | `VIEW_PRIVATE` | `PageOut[ClubRoleOut]` | Advisor allowed (read-only). |
| `GET /manage/clubs/{club_id}/applications` | `VIEW_PRIVATE` | `PageOut[ClubApplicationOut]` | Advisor allowed (read-only). |
| `POST /manage/clubs/{club_id}/applications/{app_id}/decision` | `REVIEW_APPLICATIONS` | `ClubApplicationOut` | `approved` atomically creates active `member` row + notification. |
| `POST /manage/clubs/{club_id}/roles` | `MANAGE_FACULTY_ROLES` / `MANAGE_STUDENT_COORDS` | `201 ClubRoleOut` | Enforces `permissions_json == {}` and matching canonical `users.role`. |
| `PATCH /manage/clubs/{club_id}/roles/{role_id}` | `MANAGE_FACULTY_ROLES` / `MANAGE_STUDENT_COORDS` | `ClubRoleOut` | Updates descriptive `custom_title` only. |
| `DELETE /manage/clubs/{club_id}/roles/{role_id}` | `MANAGE_FACULTY_ROLES` / `MANAGE_STUDENT_COORDS` (or self-leave) | `ClubRoleOut` | Soft-removes (`removed_at`). Calls `assert_not_sole_faculty_coordinator()`. |
| `POST /manage/clubs/{club_id}/handovers` | `INITIATE_HANDOVER` | `201 ClubHandoverOut` | Target must be active `faculty_mgmt` in same college. |
| `GET /manage/clubs/{club_id}/handovers` | `VIEW_PRIVATE` | `ClubHandoverOut[]` | Advisor allowed (read-only). |
| `GET /manage/clubs/handovers/incoming` | `require_faculty_mgmt` | `ClubHandoverOut[]` | Pending handovers addressed to caller. |
| `POST /manage/clubs/{club_id}/handovers/{handover_id}/respond` | `require_faculty_mgmt` (**target only**) | `ClubHandoverOut` | `ClubHandoverRespondRequest` allows `accepted` or `declined` only. `accepted` atomically grants `faculty_coordinator` & soft-removes initiator. |
| `POST /manage/clubs/{club_id}/handovers/{handover_id}/cancel` | `require_faculty_mgmt` (**initiator only**) | `ClubHandoverOut` | `ClubHandoverCancelRequest` (optional `note`). Sets `status="cancelled"` on a pending handover initiated by the caller. |

---

## 5. Founder Recovery Router (`backend/app/api/founder_clubs.py`)

Owned exclusively by `feature/faculty-management`. Stub prefix: `/founder/clubs`.

| Method & Path | Guard | Response | Notes |
|---|---|---|---|
| `POST /founder/clubs/{club_id}/reassign-coordinator` | `require_founder` + `get_club_for_founder_recovery()` | `FounderCoordinatorReassignOut` | Uses `appointed_by_founder_id` / `removed_by_founder_id` (trigger-validated). Writes audit log + notifies both faculty. |

---

## 6. Frontend Route Groups

- `app/app/(student)/` — owned by Workstream A (`feature/student-work`). Screen: `clubs.tsx` (`/clubs`). Non-active users redirect to `/id-check` (`pending_id`/`retake`) or `/status`; founders redirect to `/home`.
- `app/app/(manage)/` — owned by Workstream B (`feature/faculty-management`). Screen: `manage-clubs.tsx` (`/manage-clubs`, avoiding collision with root `app/app/index.tsx`). Restricted in Phase 0 to active `faculty_mgmt` accounts; student coordinators do **not** receive faculty-only navigation. Non-active users redirect to `/id-check` or `/status`.
- Shared files frozen after Phase 0: `app/app/_layout.tsx`, `app/app/home.tsx`, `app/src/types/clubs.ts`, `backend/app/main.py`, `backend/app/api/deps.py`, `backend/app/services/club_authz.py`, `backend/app/schemas/stage2.py`.
