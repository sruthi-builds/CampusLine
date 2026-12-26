# CampusLine

A multi-college platform for campus clubs, forums, events, payments, tickets, OD attendance, and safety — replacing WhatsApp groups, Google Forms, and spreadsheets. Built with a **FastAPI + PostgreSQL 18.4 + WebSockets + background worker** backend and a single **Expo (React Native, TypeScript)** codebase for iPhone, Android, and web.

---

## Problem & Why Current Tools Fail
- **WhatsApp groups** bury deadlines, leak non-college accounts, and mix casual chat with official announcements.
- **Google Forms** cannot safely lock seats, prevent duplicate payments, or enforce cancellation/refund rules.
- **Spreadsheets** lose history on accidental edits, drift out of sync with real payments, and lack role-based access control.

**CampusLine** consolidates verified campus identity, clubs, forums, events, payments, tickets, OD attendance, and safety into one multi-college platform with server-side RBAC and PostgreSQL Row-Level Security (RLS).

---

## Module Status Matrix

| Module | Migrations | Backend | Frontend | Notes |
|---|---|---|---|---|
| Accounts, Email Verification, Auth, Sessions & ID Check | `0001` | Implemented (`auth.py`, `verification.py`, `safety.py`, `founder.py`) | Implemented (`index`, `login`, `register`, `id-check`, `status`, `home`, `founder`) | AES-256-GCM encryption at rest, conservative heuristics (no auto-approve), `id_file_access_logs` |
| Clubs Ticket Counter & Student Discovery | `0002`–`0004` | Implemented (`student_clubs.py`) | Implemented (`(student)/clubs`, `club/[clubId]`, `my-memberships`, `my-applications`, `TicketCounterLady`) | Ticket-tearing animation, open join & custom application forms, recent-visit order |
| Faculty Club Management & Scoped Founder Recovery | `0003`–`0004` | Implemented (`manage_clubs.py`, `founder_clubs.py`) | Implemented (`(manage)/manage-clubs`, `manage-club/[clubId]`, `founder` Recovery tab) | `is_active_founder_recovery(uuid)`, handovers, role guards |
| Student Coordinator Desk | `0003`–`0004` | Implemented (`ClubCapability.MANAGE_APPLICATION_FORMS`) | Implemented (`(student)/coordinator/[clubId]`, `ApplicationFormEditor`) | Form editing + application review only; no settings/payments/appointments/handovers |
| Events Ferris Wheel, Payments, Waitlist, Wallet & Signed QR/OD | `0005` | Implemented (`events.py`, `payments.py`, `wallet.py`, `worker.py`) | Implemented (`(student)/events`, `event/[eventId]`, `wallet`, `(manage)/manage-events`, `FerrisWheel`, `BookingConfirmedOverlay`) | Seat locking, Razorpay test HMAC + idempotent webhooks, waitlist expiry job, signed QR check-in, sheet snapshot/restore, CSV/OD exports |
| Club Platform/Train, Forums, WebSocket Chat, DMs & Blocks | `0006` | Implemented (`forums.py`) | Implemented (`club-platform/[clubId]`, `forums/[clubId]`, `chat/[forumId]`, `messages`) | Public / `private_visible` / `private_hidden`, expiring & revocable invites, immediate member revocation, paper-aeroplane animation, `client_msg_id` retry dedup |
| Profile, Calendar, Teammate Finder & College Fests/Passes | `0006` | Implemented (`social_fests.py`) | Implemented (`profile`, `calendar`, `teammates`, `fests`) | LinkedIn-inspired profile, personal/college calendar, teammate requests/decisions, common/tier/choose-N passes with time-clash warnings |

> **Honest Unverified / External Items:** Live cloud hosting, EAS Android APK / iOS TestFlight signing, and live Razorpay test-mode merchant keys require external account credentials. Neural face-match/OCR models are not loaded (`id_checker.py` uses deterministic heuristics only and routes uncertain cases to the Founder Review Queue).

---

## Architecture

```mermaid
flowchart TD
    App["Expo App (iOS / Android / Web)\nExpo Router + TypeScript"] -->|REST + Bearer JWT| API["FastAPI Backend\nPython 3.12 + SQLAlchemy 2"]
    App -->|WebSocket + Token| WS["/api/v1/ws/forums/{id}\nIn-process Room Hub"]
    API --> DB["PostgreSQL 18.4\nFORCE RLS (campusline_app NOBYPASSRLS)"]
    API --> FS["Encrypted Local Blob Store\nAES-256-GCM (.enc) + access audit log"]
    API --> RZP["Razorpay Test Mode\nHMAC Payment & Webhook Verification"]
    Worker["Background Worker\nbackend/app/worker.py"] --> DB
```

### Database Migrations (`0001`–`0006`)
- `0001_stage1_initial`: Colleges, domains, users, sessions, email/reset tokens, ID verifications, reports, notifications, audit & file access logs (15 tables).
- `0002_stage2_clubs`: `clubs`, `club_roles`, `club_follows`, `club_applications`, `club_handovers`, `club_visits`.
- `0003_stage2b_joining_mode`: `clubs.joining_mode` (`open` | `application`).
- `0004_stage2b_scoped_founder_rls`: `is_active_founder_recovery(uuid)`, column-immutability triggers, and founder recovery RLS policies.
- `0005_stage3_events_payments_qr`: `events`, `event_bookmarks`, `event_teams`, `event_registrations`, `payment_orders`, `webhook_events`, `qr_tickets`, `attendance_sessions`, `attendance_records`, `sheet_versions`.
- `0006_stage4_forums_chat_fests`: `forums`, `forum_members`, `forum_invites`, `chat_messages`, `dm_threads`, `user_blocks`, `extended_profiles`, `teammate_posts`, `teammate_requests`, `fests`, `fest_sub_events`, `fest_passes`, `fest_pass_purchases`.

Every tenant-scoped table enforces `ENABLE` + `FORCE ROW LEVEL SECURITY`.

---

## Local Setup

```powershell
# 1. Environment files
Copy-Item .env.example backend\.env
Copy-Item app\.env.example app\.env

# 2. Migrate & bootstrap restricted RLS role (local dev campusline DB only)
cd backend
.venv\Scripts\alembic.exe upgrade head
.venv\Scripts\python.exe -m app.bootstrap_db
.venv\Scripts\python.exe -m app.seed

# 3. Run API, Worker, and Expo app
.venv\Scripts\uvicorn.exe app.main:app --reload --host 0.0.0.0 --port 8000
.venv\Scripts\python.exe -m app.worker
cd ..\app; npm start
```

> On physical phones, set `EXPO_PUBLIC_API_URL=http://<YOUR_LAN_IP>:8000/api/v1` in `app/.env`.
> With `EMAIL_BACKEND=local_file`, outgoing verification/reset emails save as JSON in `backend/storage/mail_outbox/`.

---

## Demo Accounts (Dev Seed)
- **Founders:** configured via `FOUNDER_*` variables in `backend/.env` (never public registration).
- **Student (College A):** `arjun.iot@snuchennai.edu.in` (`DemoPass#2026` in dev seed)
- **Faculty / Management (College A):** `kavya.fac@snuchennai.edu.in` (`DemoPass#2026` in dev seed)
- **Student (College B — isolation demo):** `rohan@demoit.edu.in` (`DemoPass#2026` in dev seed)

---

## Hackathon Demo Script (5 Minutes)
1. **Identity & Safety:** Log in as Founder → open `ID Queue` → inspect encrypted ID/selfie (logged to `id_file_access_logs`) → open `Recovery` tab to show scoped single-club reassignment.
2. **Clubs Ticket Counter:** Log in as Student → tap a club ticket bunch → watch Ticket Counter Lady handover animation → demonstrate **OPEN JOIN** vs custom **APPLY** form → follow/unfollow.
3. **Club Station & Forums:** Tap **Open Club Platform (Train & Forums)** → tap the train carriage → view railway departure board → create/join forum → send live WebSocket chat with paper-aeroplane animation → demonstrate invite link, `admins_only`, and member blocking.
4. **Events Ferris Wheel & Wallet:** Open Events Ferris Wheel (day/night toggle) → register for an event → trigger Booking Confirmed parachute animation (server-confirmed only) → open **Ticket Wallet** to show signed fixed QR pass.
5. **Faculty Management & Attendance:** Log in as Faculty → create event → open sheet & QR Check-In → paste signed QR payload (blocks duplicate scans) → snapshot & restore sheet version without altering payment state → check CSV/OD export URLs.
6. **Social & Fests:** Open **Event Calendar** (Personal vs College), **Teammate Finder** (post + incoming request accept), **Extended Profile**, and **College Fests** (select overlapping sub-events to trigger live server-side time-clash warnings).

---

## Running Verification Tests
```powershell
cd backend
.venv\Scripts\pytest.exe -v tests
.venv\Scripts\ruff.exe check app tests alembic/versions

cd ..\app
npm run typecheck
```
PostgreSQL RLS tests run automatically when `TEST_DATABASE_URL`, `TEST_DATABASE_MIGRATION_URL`, and `TEST_STAGE2B_*` / `TEST_STAGE3_*` / `TEST_STAGE4_*` env vars point at an isolated temporary PostgreSQL cluster.

## Open-Source Stack & AI Disclosure
FastAPI, SQLAlchemy 2, Alembic, psycopg, Pydantic v2, PyJWT, argon2-cffi, cryptography, Pillow, NumPy, pytest, ruff, Expo, React Native, Expo Router, Expo Camera, Expo Secure Store, PostgreSQL. Built with AI coding assistance (Google Antigravity) under team review and verification.
