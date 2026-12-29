# CampusLine

A multi-college platform for campus clubs, forums, events, payments, signed QR tickets, OD attendance, direct messaging, and institutional onboarding — replacing fragmented WhatsApp groups, Google Forms, and spreadsheets. Built with a **FastAPI + PostgreSQL 18 + WebSockets + background worker** backend and an **Expo (React Native, TypeScript)** client codebase for iOS, Android, and web.

- **Live Backend API (Render):** `https://campusline-api.onrender.com`
  - Health probe: `https://campusline-api.onrender.com/healthz`
  - Readiness probe: `https://campusline-api.onrender.com/readyz`
  - Interactive API docs: `https://campusline-api.onrender.com/docs` (OpenAPI) / `/redoc`
- **Frontend Web URL:** `<FRONTEND_URL_PENDING_DEPLOYMENT>` *(placeholder — no web hosting CLI/credentials configured in this workspace; build verified via `expo export --platform web`)*

---

## Problem & Why Current Tools Fail

- **WhatsApp groups** bury deadlines, leak non-college accounts, and mix casual chat with official announcements.
- **Google Forms** cannot safely lock seats, prevent duplicate payments, or enforce cancellation/refund rules.
- **Spreadsheets** lose history on accidental edits, drift out of sync with real payments, and lack role-based access control.

**CampusLine** consolidates verified campus identity, clubs, forums, events, payments, tickets, OD attendance, direct messaging, and safety into one multi-college platform with server-side RBAC and PostgreSQL Row-Level Security (`ENABLE` + `FORCE RLS`).

---

## Architecture

```mermaid
flowchart TD
    Client["Primary Expo App (mobile/ — iOS / Android / Web)\nExpo ~58 · React Native 0.88 · TypeScript 6"] -->|REST /api/v1 + Bearer JWT| API["FastAPI Backend (Render)\nPython 3.12 + SQLAlchemy 2 (--workers 1)"]
    Client -->|"WebSocket (/ws/sync, /ws/forums, /ws/dm)"| API
    API -->|"campusline_app (NOBYPASSRLS)\nSET LOCAL RLS GUCs"| DB["Neon PostgreSQL 18.7\n67 tables · 66 FORCE RLS · 84 policies"]
    API -->|"AES-256-GCM (.enc blobs)"| Storage["Backblaze B2 Private Bucket (S3 API)\nor Local Storage (dev)"]
    API -->|"Verification / Reset / Onboarding"| Email["Gmail SMTP (TLS)\nor local_file outbox (dev)"]
    API -->|"HMAC / Webhooks"| Razorpay["Razorpay (Test Mode / Prod)\nNo mock fallback in production"]
    Worker["Background Worker (app.worker)\nAdvisory Locks · --once supported"] --> DB
    Worker --> Email
```

### Live Production Infrastructure Stack

| Layer | Current Setup |
| :--- | :--- |
| **Backend API** | FastAPI (`uvicorn --workers 1`, Python 3.12, `uv.lock`) deployed on **Render** (`https://campusline-api.onrender.com`) |
| **Database** | **Neon PostgreSQL `18.7`** (`neondb`, Alembic `0018_rls_financial_hardening`, `campusline_app` `NOBYPASSRLS` via pooled `-pooler` URL) |
| **Encrypted File Storage** | **Backblaze B2** private S3-compatible bucket (`boto3`, path-style addressing, `when_required` checksums, AES-256-GCM ciphertext unchanged) |
| **Email Delivery** | SMTP adapter with TLS (`smtplib`, supports port `587` STARTTLS and `465` SSL; `local_file` JSON outbox in dev) |
| **Payments** | Razorpay REST/HMAC/webhook integration (see [Payments & Razorpay Mode](#payments--razorpay-mode) below) |
| **CI/CD** | GitHub Actions ([.github/workflows/ci.yml](.github/workflows/ci.yml)) — `backend` (Ruff + PG18 + pytest), `frontend` (`tsc --noEmit`), `docker` (Compose config + image build + hygiene check) |
| **Primary Frontend (`mobile/`)** | Scenic CampusLine UI (Neel's `mobile/` app — Ferris Wheel events, Ticket Counter clubs, Departure Board forums, Train Carriage chat, Paper Aeroplane send, Parachute booking) adapted strictly to `/api/v1` (`expo ^58.1.5`, React `19.3.0`, RN `0.88.2`, TS `~6.0.3`; web & Android bundle checks run) |
| **Previous Frontend (`app/`)** | Earlier Expo Router frontend (`expo ~52.0.0`, RN `0.76.9`) preserved for reference and CI compatibility (`frontend` job runs `app/` `tsc --noEmit`) |

---

## Primary Roles & Hierarchical Authority

CampusLine strictly separates **primary account roles** from **organisational positions**. Being appointed to or removed from a club/vertical position never changes or deactivates a user's base account role.

### Four Primary Account Roles

| Role | Scope & Core Responsibilities |
| :--- | :--- |
| `founder` | Platform-level governance: approve/reject institution onboarding applications, appoint/replace/revoke the primary `college_admin`, toggle college verification suspension, manage domains, resolve reports, disable/restore users, inspect audit logs, and perform scoped coordinator recovery. |
| `college_admin` | Single active primary administrator per college (enforced at DB level in `0016`): create clubs & fests, manage college events and flexible admin calendar, configure approved domains & verification policies, run bulk CSV/Excel student onboarding, suspend/restore students, update graduation years, and deactivate faculty (automatically revoking active appointments). Cannot scan event QR tickets. |
| `faculty` | Verified faculty member: browse campus events/fests/calendar, participate in faculty coordination forums and DMs, submit college-admin requests, and oversee assigned clubs/activities when appointed. **Blocked by PostgreSQL RLS** from accessing student-only Open Club Forums. |
| `student` | Verified student member: discover/join/apply to clubs, join student-only Open Club Forums, register for events & fest passes, view signed QR tickets in Wallet, post/respond in Teammate Finder, use DMs, and complete camera-only college ID verification (with optional separate non-ID avatar replacement). |

### Delegated Organisational Positions (Separate from Primary Role)

- **Faculty Coordinator / Faculty Advisor** — club oversight, leadership invitations, handovers, and authorised event management.
- **Club Head / Vertical Head / Senior Core / Junior Core** — scoped strictly to assigned club/vertical capabilities (subset of the delegator's effective permissions); `junior_core` has no `create_activity` permission by default.
- **Event QR Scanners (`event_scanners`)** — per-event ticket check-in duty and audited student ID image preview during scanning; revoked automatically on event cancellation/deletion, user deactivation, or graduation.

---

## Module & Implementation Status Matrix

| Module | Migrations | Backend Status | Frontend Status & Honest Notes |
| :--- | :--- | :--- | :--- |
| Auth, Sessions, Domain Gating & Password Reset | `0001`, `0010` | **Implemented & Tested** (Argon2id, rotating refresh, live WS session revocation, rate limiting) | Implemented (`login`, `register`, `verify-email`, `forgot-password`, `reset-password`, `activate-account`) — final QA pending |
| Unified Single-ID Camera Verification & Separate Avatars | `0001`, `0011` | **Implemented & Tested** (`Register → Verify Email → College ID Photo → Active → Home`; AES-256-GCM; audited access logs; separate non-ID avatar upload) | Implemented (`id-check`, `status`, `profile`) — deterministic blur/glare heuristics only (no neural OCR/face match) |
| Public Institution Onboarding | `0013` | **Implemented & Tested** (`X-Status-Token`, rate-limited, encrypted supporting docs, founder review) | Implemented (`institution-apply`, `founder`) — final QA pending |
| Bulk CSV/Excel Student Onboarding | `0010` | **Implemented & Tested** (`openpyxl` preview, validation, duplicate detection, commit, activation emails, error report) | Implemented (`college-admin`) — final QA pending |
| Strict 4-Role Hierarchy & Delegated Club Management | `0002`–`0004`, `0012`, `0015`, `0016` | **Implemented & Tested** (single active `college_admin`, teams/verticals, invitations, handovers, scoped founder recovery RLS) | Implemented (`manage-clubs`, `manage-club/[clubId]`, `coordinator/[clubId]`, `college-admin`) — final QA pending |
| Clubs Discovery, Open Join & Applications | `0002`–`0003` | **Implemented & Tested** | Implemented (`clubs`, `club/[clubId]`, `my-memberships`, `my-applications`) — final QA pending |
| Events, Fests, Scheduling Conflicts & Registrations | `0005`, `0006`, `0008`, `0017` | **Implemented & Tested** (explicit fest dates & `reg_close_at`, sub-events, seat locking, FIFO waitlist, sheet snapshots/restore, CSV/XLSX/OD export) | Implemented (`events`, `event/[eventId]`, `fests`, `fest-detail/[festId]`, `manage-events`) — final QA pending |
| Payments, Refunds, Webhooks & Reconciliation | `0005`, `0008`, `0018` | **Implemented & Tested** (canonical lock order, two-phase Razorpay calls outside locks, webhook signature/amount/currency checks, `reconcile=true`) | Implemented (`payment-return`, `wallet`) — see [Payments & Razorpay Mode](#payments--razorpay-mode) |
| Signed QR Tickets & Event-Specific Scanners | `0005`, `0008`, `0016` | **Implemented & Tested** (HMAC-SHA256 `cl1.*` tickets, duplicate-scan prevention, RLS-safe audited ID preview for authorised scanners) | Implemented (`wallet`, `scanner`, `event-attendance/[eventId]`) — final physical-device QA pending |
| Forums, Open Club Forums & Live WebSocket Chat | `0006`, `0012`, `0014`, `0018` | **Implemented & Tested** (public/`private_visible`/`private_hidden`, recipient invites, moderators, `is_open_club_forum` RLS hiding Open Club Forums from staff) | Implemented (`club-platform/[clubId]`, `forums/[clubId]`, `chat/[forumId]`) — final QA pending |
| Email-Style Direct Messaging & Blocking | `0006`, `0015` | **Implemented & Tested** (search, request/accept/reject/cancel/block/report, `/ws/dm/{threadId}`, participant-only RLS) | Implemented (`messages`) — final QA pending |
| Admin Calendar, Extended Profile, Teammates & Notifications | `0006`–`0008`, `0014` | **Implemented & Tested** (preferences, read/read-all, 24h reminders, entity-linked navigation) | Implemented (`calendar`, `profile`, `teammates`, `notifications`) — final QA pending |
| Persistent Encrypted File Storage (Backblaze B2 / Local) | `0001`, `0013` | **Implemented & Tested** (`boto3` S3-compatible client reuse, `404`/`503` safe mapping, `6/6` existing `.enc` blobs uploaded & SHA-256 verified) | Authenticated end-to-end verification in deployed frontend pending |
| Background Worker & Cross-Portal Sync | `0005`, `0007`, `0018` | **Implemented & Tested** (advisory locks, two-phase SMTP, retry/backoff, stale hold expiry, heartbeat, `/ws/sync`) | Render separate worker/cron deployment pending final decision |
| GitHub Actions CI & Docker PG18 | — | **Implemented** (`backend`, `frontend`, `docker` jobs in `.github/workflows/ci.yml`; verified green through `d4bd7a6`) | Web/EAS APK/TestFlight builds pending final frontend QA |

---

## Repository Structure

```text
CampusLine/
├── .env.example                 # Root Docker Compose + Expo environment template
├── .github/workflows/ci.yml     # CI: backend (Ruff + PG18 + pytest), frontend (tsc), docker
├── DEPLOYMENT.md                # Production deployment & EAS build reference
├── docker-compose.yml           # PostgreSQL 18 Alpine, single-worker API, worker, storage mounts
├── docs/                        # MAC_IOS_DEVELOPMENT.md, STAGE2_API_CONTRACTS.md, migrations_draft/
├── backend/
│   ├── Dockerfile               # Python 3.12-slim, uv sync --frozen --no-dev, --workers 1
│   ├── .dockerignore            # Blocks .env, dumps, private storage, caches, tests
│   ├── .env.example             # Complete backend environment template (no secrets)
│   ├── pyproject.toml           # Backend dependencies (incl. boto3, openpyxl, psycopg[binary])
│   ├── uv.lock                  # Reproducible dependency lockfile (60 packages)
│   ├── alembic.ini & alembic/   # 18 migrations (0001 -> 0018_rls_financial_hardening)
│   ├── app/
│   │   ├── api/                 # 21 files (19 active routers + deps + serializers) — 234 routes
│   │   ├── core/                # config, database, encryption, rate_limit, security
│   │   ├── models/              # SQLAlchemy 2 ORM models
│   │   ├── schemas/             # Pydantic v2 schemas
│   │   ├── services/            # file_storage, email_service, razorpay_service, qr_signing,
│   │   │                        # club_authz, sync_hub, id_checker, audit
│   │   ├── bootstrap_db.py      # Creates campusline_app (NOBYPASSRLS) + grants + RLS helpers
│   │   ├── main.py              # FastAPI entrypoint
│   │   └── worker.py            # Advisory-locked background worker (--once supported)
│   └── tests/                   # 33 test files (127 passing tests on isolated PG 18.4)
├── mobile/                      # PRIMARY UI — Scenic Expo ~58 / React Native 0.88 / TS app wired to /api/v1
│   ├── .env.example             # EXPO_PUBLIC_API_URL=https://campusline-api.onrender.com/api/v1
│   ├── package.json             # start, android, ios, web, build:web, typecheck
│   ├── App.tsx                  # Auth/role gate (4 roles), 6-tab floating bar, notifications, CollegeAdminModal
│   └── src/
│       ├── api/client.ts        # Normalized /api/v1 client, refresh rotation, FormData, WS URL, offline wallet cache
│       ├── context/AuthContext.tsx # 4-role UserSummary & college-verification state
│       ├── components/          # AuthImage, QrCodeSvg, RazorpayCheckoutModal, art/ (scenic SVG/animated scenes)
│       └── screens/             # Auth, Verification, EventsFerrisWheel, EventDetail, CreateEvent,
│                                # ClubsTicketCounter, TrainChat, Calendar, Wallet, Chats, Profile,
│                                # Fests, Teammates, CollegeAdminModal, FounderDashboard
└── app/                         # Earlier Expo ~52 / Expo Router frontend (preserved fallback + CI check)
```

---

## Tech Stack

- **Backend:** Python `3.12`, FastAPI, Uvicorn (`--workers 1`), SQLAlchemy 2, Alembic, `psycopg[binary]` 3, Pydantic v2 & `pydantic-settings`, PyJWT, `argon2-cffi`, `cryptography` (AES-256-GCM), `boto3` (S3/Backblaze B2), Pillow, NumPy, `openpyxl`, `httpx`, `email-validator`.
- **Database:** PostgreSQL `18` (`18.4` local/CI, `18.7` Neon production) with strict tenant/role Row-Level Security (`ENABLE` + `FORCE RLS`).
- **Primary Frontend (`mobile/`):** Expo `^58.1.5`, React `19.3.0`, React Native `0.88.2`, TypeScript `~6.0.3`, `expo-camera`, `expo-secure-store`, `expo-haptics`, `expo-linear-gradient`, `react-native-svg`, `qrcode`, `react-native-web`.
- **Previous Frontend (`app/`):** Expo `~52.0.0`, React `18.3.1`, React Native `0.76.9`, Expo Router `~4.0.15`, TypeScript `^5.3.3`.
- **Tooling & Quality:** `uv` (`uv.lock`), `pytest`, `pytest-asyncio`, `ruff`, GitHub Actions, Docker Compose.

---

## Database Schema & Migrations (`0001`–`0018`)

All `66` application tables enforce **`ENABLE` and `FORCE ROW LEVEL SECURITY`** (only `alembic_version` is excluded), with `84` RLS policies, `192` foreign keys, and `277` indexes. Runtime traffic connects as the unprivileged **`campusline_app`** role (`rolsuper = false`, `rolbypassrls = false`).

| Revision | Summary |
| :--- | :--- |
| `0001_stage1_initial` | Colleges, domains, users, sessions, email/reset tokens, ID verifications, reports, notifications, audit & file access logs |
| `0002_stage2_clubs` | `clubs`, `club_roles`, `club_follows`, `club_applications`, `club_handovers`, `club_visits` |
| `0003_stage2b_joining_mode` | `clubs.joining_mode` (`open` \| `application`) |
| `0004_stage2b_scoped_founder_rls` | `public.is_active_founder_recovery(uuid)` (`SECURITY DEFINER`), immutability triggers, scoped founder RLS |
| `0005_stage3_events_payments_qr` | Events, bookmarks, teams, registrations, payment orders, webhooks, QR tickets, attendance, sheet versions |
| `0006_stage4_forums_chat_fests` | Forums, members, invites, chat messages, DMs, blocks, extended profiles, teammates, fests & passes |
| `0007_notification_preferences` | Notification preferences & reminder support |
| `0008_platform_completeness` | Event posters/tags/windows, internships, team size, paid fest passes, `attendance_rejections`, `fest_coordinators`, `chat_read_cursors`, `push_tokens` |
| `0009_founder_faculty_workflows` | `college_admin_requests`, `college_verification_policies`, `club_role_invitations`, `club_teams`, `club_team_members` |
| `0010_college_onboarding` | `account_activations`, `bulk_import_batches`, `bulk_import_rows` |
| `0011_student_id_only` | Nullable `selfie_file_id` for unified single-ID camera verification |
| `0012_org_hierarchy_forums` | 4-role migration, `college_admin_appointments`, forum invitations & moderators |
| `0013_institution_onboarding` | Public institution onboarding applications & encrypted supporting documents |
| `0014_admin_calendar_and_forums` | Flexible admin calendar entries & Open Club Forum uniqueness |
| `0015_dm_activities_hierarchy` | Email-style `dm_requests`, DM reporting, delegated vertical permissions |
| `0016_event_scanners_and_single_admin` | Per-event `event_scanners` & single active `college_admin` constraint |
| `0017_fest_reg_close_at` | Explicit `fests.reg_close_at` and schedule ordering constraint |
| `0018_rls_financial_hardening` | Fixed `0008` GUC name, `public.is_open_club_forum(uuid, uuid)` restrictive policy, founder appointment RLS, RLS on `sessions`/`password_resets`/`colleges`/`college_domains`/`background_jobs`, partial unique index `uq_fest_pass_user_active` |

> **Important migration/bootstrap order:** Always run `alembic upgrade head` **before** `python -m app.bootstrap_db` on a fresh database so `bootstrap_db` can revoke `PUBLIC` and grant `EXECUTE` to `campusline_app` on both `public.is_active_founder_recovery(uuid)` and `public.is_open_club_forum(uuid, uuid)`.

---

## Local Development Setup (Windows PowerShell)

### Prerequisites
- **Python `3.12`** and **`uv`**
- **PostgreSQL `18`** (local install or Docker Compose)
- **Node.js `20+`** and **`npm`** (for the Expo client)

### Option A: Native Local Backend + Worker

```powershell
# 1. Clone the repository
git clone https://github.com/sruthi-builds/CampusLine.git
cd CampusLine

# 2. Install locked backend dependencies
cd backend
uv sync --frozen --extra dev

# 3. Copy the BACKEND environment template (never copy the root .env.example into backend/.env)
Copy-Item .env.example .env
# Edit backend\.env with your local PostgreSQL 18 credentials, strong keys, and mail settings.

# 4. Run migrations and bootstrap the restricted NOBYPASSRLS role (order matters!)
uv run alembic upgrade head
uv run python -m app.bootstrap_db

# OPTIONAL — ONLY on a brand-new, empty disposable development database:
# NEVER run app.seed on production, staging, existing, or restored databases.
# uv run python -m app.seed

# 5. Start FastAPI (single worker required while WebSocket hubs are in-process)
uv run uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 1
```

In a **second PowerShell terminal** (for graduation sweeps, expired payment/waitlist releases, 24h reminders, and retryable emails):

```powershell
cd backend
uv run python -m app.worker          # continuous loop
# Or single sweep:
uv run python -m app.worker --once
```

### Option B: Docker Compose (PostgreSQL 18 Alpine)

Normal API startup intentionally does **not** run migrations or `python -m app.seed`.

```powershell
# From the repository root:
Copy-Item backend\.env.example backend\.env
# Edit backend\.env and export POSTGRES_DB, POSTGRES_USER, POSTGRES_PASSWORD, APP_DB_ROLE_PASSWORD
# (or place those 4 variables in a git-ignored root .env beside docker-compose.yml).

# 1. Start PostgreSQL 18 (dedicated `pgdata18` volume — never touches legacy PG16 volumes)
docker compose up -d postgres

# 2. Run migrations and bootstrap campusline_app explicitly (never run app.seed on existing/restored DBs)
docker compose run --rm --no-deps api alembic upgrade head
docker compose run --rm --no-deps api python -m app.bootstrap_db

# 3. Start single-worker API and background worker
docker compose up -d --build api worker
```

### Primary Frontend Setup (`mobile/` — Expo Web / Android / iOS)

```powershell
cd mobile
Copy-Item .env.example .env
# Defaults to production backend:
#   EXPO_PUBLIC_API_URL=https://campusline-api.onrender.com/api/v1
# For local backend testing on a phone, replace with http://<YOUR_LAN_IP>:8000/api/v1.

npm ci
npm run typecheck      # tsc --noEmit
npm run build:web      # expo export --platform web -> mobile/dist
npx expo start --clear # Expo Go (Android / iOS) or press w for web
```

> **Legacy `app/` fallback:** The earlier Expo `~52` router client remains under `app/` (`cd app; npm ci; npm run typecheck; npx expo start --clear`) and is currently checked by the GitHub Actions `frontend` job. Once deployed, add the production frontend origin to Render's `CORS_ORIGINS`.

> **Frontend integration notes:** Club applications strictly send `answers_json` matching each club's `application_form_json` schema. Ad-hoc non-club group chats are intentionally not supported on `/api/v1` — group conversations live in **Club Forums** under the **Clubs** tab. Paid checkout uses hosted Razorpay links and server reconciliation with **zero** mock/simulated payment confirmation.

---

## Environment Variables Reference

Copy [backend/.env.example](backend/.env.example) → `backend/.env` for backend configuration, and [app/.env.example](app/.env.example) → `app/.env` for Expo. **Never commit `.env` files, keys, passwords, or database dumps.**

| Group | Variables | Notes |
| :--- | :--- | :--- |
| **Core & CORS** | `APP_ENV`, `APP_NAME`, `DEBUG`, `PUBLIC_APP_URL`, `API_PREFIX`, `CORS_ORIGINS` | Any `APP_ENV` outside `{development, dev, local, test}` enforces strict secret validation and disables mock payments. |
| **Database** | `DATABASE_MIGRATION_URL`, `DATABASE_URL`, `APP_DB_ROLE_PASSWORD`, `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | Use `postgresql+psycopg://...` (`?sslmode=require` on Neon). Direct URL for migrations/bootstrap; pooled (`-pooler`) URL with `campusline_app` for runtime API & worker. |
| **Auth & Signing** | `JWT_SECRET`, `JWT_ALGORITHM`, `ACCESS_TOKEN_MINUTES`, `REFRESH_TOKEN_DAYS`, `AUTH_RATE_LIMIT_PER_MIN`, `QR_SIGNING_SECRET` | `JWT_SECRET` (≥32 chars) and `QR_SIGNING_SECRET` (≥32 chars) are mandatory in `staging`/`production`. |
| **Encryption at Rest** | `FILE_ENCRYPTION_KEY`, `EMAIL_PAYLOAD_ENCRYPTION_KEY` | Base64-encoded 32-byte AES-256-GCM keys. Mandatory in `staging`/`production`. **Never rotate** `FILE_ENCRYPTION_KEY` if existing `.enc` blobs must remain decryptable. |
| **Storage** | `STORAGE_BACKEND`, `LOCAL_STORAGE_DIR`, `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT_URL`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | `local` (dev) or `s3` (Backblaze B2 private bucket recommended). Falls back to `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` if `S3_*` creds are blank. |
| **Email** | `EMAIL_BACKEND`, `MAIL_OUTBOX_DIR`, `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_USE_TLS` | `local_file` writes JSON messages to `MAIL_OUTBOX_DIR` in dev; `smtp` sends real multipart HTML/text emails over TLS (`587` STARTTLS or `465` SSL). |
| **TTLs & Heuristics** | `EMAIL_VERIFY_TTL_MINUTES`, `PASSWORD_RESET_TTL_MINUTES`, `ACCOUNT_ACTIVATION_TTL_HOURS`, `ID_BLUR_MIN_VARIANCE`, `ID_GLARE_MAX_RATIO`, `ID_MIN_WIDTH`, `ID_MIN_HEIGHT`, `ID_AUTO_APPROVE_ENABLED` | Defaults are documented in `backend/.env.example`. |
| **Payments** | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `PAYMENT_HOLD_MINUTES`, `WAITLIST_OFFER_MINUTES` | See [Payments & Razorpay Mode](#payments--razorpay-mode) below. |
| **Worker & Optional** | `GRADUATION_CUTOFF_MONTH`, `GRADUATION_CUTOFF_DAY`, `WORKER_POLL_SECONDS`, `REDIS_URL`, `EXPO_PUSH_ACCESS_TOKEN` | `REDIS_URL` is reserved for future multi-worker WS scaling. |

*(No demo credentials, passwords, or secrets are stored in this repository.)*

---

## Storage & Email Configuration

### Encrypted File Storage (Local vs Backblaze B2)

- Every ID card, avatar, club logo, event poster, and institution onboarding document is encrypted with **AES-256-GCM** using per-record `AAD` and `sha256_ciphertext` integrity checking before storage.
- Database tables store **only bare filenames** (`{purpose}_{uuid}.enc`, `inst_doc_{uuid}.enc`) — switching between `local` and `s3` requires **zero database migration**.
- **Local dev:** `STORAGE_BACKEND=local` saves blobs to `LOCAL_STORAGE_DIR` (default `./storage/encrypted_files`).
- **Production (Backblaze B2 private bucket):** Set `STORAGE_BACKEND=s3`, `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT_URL` (`https://s3.<region>.backblazeb2.com`), and bucket-scoped `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`. Always keep the bucket **private** — CampusLine authenticates, decrypts, and audit-logs every read. Missing blobs return `404`; corruption/provider failures return safe `503` responses with zero credential leakage.

### Email Delivery (`local_file` vs Gmail SMTP)

- Verification, password-reset, bulk-activation, and institution-onboarding emails use **single-use opaque tokens and clickable links** sent synchronously inside the API request (no worker required for signup/reset emails).
- For local dev without SMTP, keep `EMAIL_BACKEND=local_file` (saves JSON files to `backend/storage/mail_outbox/`).
- For real delivery with Gmail SMTP (App Password required, never your account password): set `EMAIL_BACKEND=smtp`, `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, `SMTP_USE_TLS=true`, and set `EMAIL_FROM`, `SMTP_USER`, and `SMTP_PASSWORD` in your git-ignored `backend/.env` or secret manager.
- The background worker (`app.worker`) is needed only for **24-hour upcoming event reminders** and **retrying queued jobs**.

---

## Payments & Razorpay Mode

- **Development / test without keys:** When `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` are unset in `development`/`test`, CampusLine uses clearly labelled **`razorpay_mock_dev`** order/refund IDs while still enforcing HMAC-SHA256 verification and seat-locking state machines. Existing demo payment records are marked `demo_test` and cannot trigger real charges.
- **Razorpay Test Mode (`rzp_test_...`):** Supported for orders, hosted payment links, refunds, reconciliation (`GET /api/v1/payments/status?reconcile=true`), and webhook validation (`POST /api/v1/payments/webhook` checking signature, `payment_id`, `amount`, and `currency` before idempotency insert).
- **Production (`APP_ENV=production`):** Live payments are **not** assumed configured. `razorpay_service.py` intentionally **refuses mock fallback** in production and returns HTTP `503` on paid checkout/refund calls if valid Razorpay credentials are missing.

---

## API Overview

The FastAPI backend exposes **`234` routes** (`231` HTTP + `3` WebSocket) across **19 active router modules**, with live OpenAPI docs at `/docs` and `/redoc`.

- **Health:** `/healthz`, `/readyz` (redacts raw DB errors on `503`)
- **Auth & Sync:** `auth.py` (registration, login, refresh, logout, verify-email, activate-account, password reset, public domains), `sync.py` (`/auth/me/responsibilities`, `WS /ws/sync`)
- **Verification & Onboarding:** `verification.py` (single-ID camera check, owner-only `my-files`), `institution_onboarding.py` (public application + `X-Status-Token` docs + founder approval), `onboarding.py` (bulk CSV/Excel student import, suspend/restore)
- **Governance & Hierarchy:** `founder.py`, `founder_clubs.py`, `workflows.py` (single primary admin, club leadership invites, teams/verticals, policies, faculty deactivation, grad-year updates)
- **Clubs, Events & Fests:** `student_clubs.py`, `manage_clubs.py`, `events.py` (discovery, conflicts, registrations, waitlist, teams, sheet snapshots, exports, `event_scanners`, audited QR ID preview), `social_fests.py` (fests, passes, admin calendar, personal calendar, profile, teammates)
- **Payments, Wallet & Media:** `payments.py` (confirm/fail/link/status/webhook), `wallet.py`, `media.py` (avatars, club logos, event posters)
- **Forums, DMs & Safety:** `forums.py` (forums, invites, moderators, blocks, `WS /ws/forums/{forum_id}`), `dm.py` (search, requests, threads, `WS /ws/dm/{thread_id}`), `safety.py` (directory, notifications, preferences, push tokens, reports)

---

## Production Deployment Summary (Render + Neon)

See [DEPLOYMENT.md](DEPLOYMENT.md) for the complete checklist.

1. **Neon PostgreSQL `18.7`:** Use the **direct (unpooled)** URL for `alembic upgrade head` and `python -m app.bootstrap_db`, and the **pooled (`-pooler`)** URL with `campusline_app` for runtime `DATABASE_URL` (`postgresql+psycopg://...?sslmode=require`).
2. **Render Web Service (Docker, root dir `backend`):**
   - Command: `uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1` (or set `PORT=8000` to match `backend/Dockerfile`).
   - Health Check Path: `/readyz`.
   - Do **not** run `alembic`, `bootstrap_db`, or `app.seed` inside the API start command.
   - Set all strict env vars (`APP_ENV=production`, `DATABASE_URL`, `JWT_SECRET`, `QR_SIGNING_SECRET`, `FILE_ENCRYPTION_KEY`, `EMAIL_PAYLOAD_ENCRYPTION_KEY`, `CORS_ORIGINS`, `PUBLIC_APP_URL`, `STORAGE_BACKEND=s3` + `S3_*`, `EMAIL_*`).
3. **Background Worker (optional for API startup, required for scheduled jobs):** Deploy as a separate Render Worker (`python -m app.worker` with higher `WORKER_POLL_SECONDS` to preserve Neon compute) or Cron Job (`python -m app.worker --once` every 10–15 minutes).

---

## Testing, Linting & CI

```powershell
# Backend lint
cd backend
uv run ruff check app tests

# Backend tests (latest verified isolated PostgreSQL 18.4 run: 127 passed, 1 warning)
# Note: PostgreSQL RLS/migration tests activate when TEST_DATABASE_* env vars point to a
# disposable PG18 database (see .github/workflows/ci.yml for the exact variable list).
uv run pytest -q --tb=short

# Primary frontend (mobile/) TypeScript check & production web build
cd ..\mobile
npm ci
npm run typecheck
npm run build:web

# Earlier fallback frontend (app/) TypeScript check (used by CI frontend job)
cd ..\app
npm ci
npm run typecheck
```

GitHub Actions ([.github/workflows/ci.yml](.github/workflows/ci.yml)) automatically runs on every push to `main` and every pull request:
1. **`backend`:** `postgres:18-alpine` service, `uv sync --frozen --extra dev`, `ruff check app tests`, `alembic upgrade head`, `python -m app.bootstrap_db`, full `pytest`.
2. **`frontend`:** Node `20`, `npm ci`, `npm run typecheck`.
3. **`docker`:** `docker compose config` validation (PG18, no auto-seed, `--workers 1`, storage mount), `docker build` using `backend/Dockerfile`, and image hygiene check (no `.env`, no `*.enc`, clean `import app.main`).

---

## Security Architecture & Known Limitations

- **Enforced Security:** `ENABLE` + `FORCE RLS` on `66/66` app tables; `campusline_app` is `NOBYPASSRLS`; `SET LOCAL` transaction-scoped GUCs with `after_begin` re-application; locked-down `SECURITY DEFINER` helpers (`public_exec = false`); AES-256-GCM encrypted files with `AAD` & checksum checks; audited private ID reads; live `UserSession` validation & thread-safe WS disconnects on logout/reset/suspend; fail-closed production secret checks; redacted `/readyz` errors; no mock payment fallback in production.
- **Current Limitations (Honest Disclosures):**
  - **Single API worker required:** `SyncHub` and `_RoomHub` WebSocket hubs are in-process — Redis pub/sub must be added before scaling to multiple API workers/replicas.
  - **ID verification checks:** `id_checker.py` uses deterministic blur/glare heuristics rather than neural OCR/face-match ML.
  - **External services & live QA pending:** Live Razorpay checkout/refunds/webhooks, outbound SMTP on Render (some hosts restrict port `587`), Expo Push APNs/FCM credentials, hosted web deployment (requires hosting CLI/credentials & adding origin to `CORS_ORIGINS`), and full physical-device QA on `mobile/`.
  - **Mobile frontend scope notes:** Ad-hoc non-club group chats are replaced by Club Forums; bulk CSV/Excel student import UI, institution supporting-document upload UI, and separate avatar picker remain in `app/` / API and are not yet surfaced in `mobile/`'s compact modals.
  - **Low-risk backlog:** Pagination on remaining high-growth list routes (`events`, `forums`, `founder/users`), `upload_club_logo` reusing `purpose="avatar"` due to `0001` `ck_enc_file_purpose`, and `StarletteDeprecationWarning` on `httpx` in tests.

---

## Hackathon Demo Flow *(Final Frontend Alignment Pending)*

*(High-level flow — align final screen walkthrough & screenshots once frontend QA is complete.)*

1. **Institution Onboarding & Identity:** Public institution application → Founder approval → College Admin setup → Student/Faculty email verification & camera-only college ID check.
2. **Clubs & Hierarchy:** Create clubs, delegate vertical/core roles, demonstrate student-only Open Club Forums (hidden from staff via RLS) vs team forums.
3. **Events, Payments & QR Tickets:** Create events/fests with conflict checks → register → verify Wallet QR pass → scan via authorised `event_scanners` account (with audited ID preview & duplicate-scan protection).
4. **DMs, Calendar & Safety:** Send/accept/report DM request → check personal vs college vs admin calendar → inspect notifications & audit logs.

---

## Team / Contributors

| Name | Role | GitHub |
| :--- | :--- | :--- |
| `<TEAM_MEMBER_1_NAME>` | `<ROLE>` | `<GITHUB_HANDLE>` |
| `<TEAM_MEMBER_2_NAME>` | `<ROLE>` | `<GITHUB_HANDLE>` |
| `<TEAM_MEMBER_3_NAME>` | `<ROLE>` | `<GITHUB_HANDLE>` |

*(Placeholder table — update with confirmed contributor details.)*

## AI Tooling Disclosure

Built with AI coding assistance (**ChatGPT** and **Google Antigravity**) under team review, integration, testing, and verification.
