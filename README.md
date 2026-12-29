# CampusLine

**CampusLine** is a unified, multi-college campus management platform built for students, clubs, faculty, college administrators, and platform founders. It replaces fragmented WhatsApp groups, Google Forms, and spreadsheets with one verified, real-time ecosystem for institutional onboarding, club hierarchies, forums, events, fests, payments, signed QR tickets, On-Duty (OD) attendance, direct messaging, and campus safety.

- **Latest Integration Commit:** `139c20c` (`mobile/` integrated with production `/api/v1` backend)
- **Live Backend API (Render):** `https://campusline-api.onrender.com`
- **API Base URL:** `https://campusline-api.onrender.com/api/v1`
- **Interactive Swagger / OpenAPI Docs:** `https://campusline-api.onrender.com/docs` *(ReDoc: `/redoc`)*
- **Health & Readiness Probes:** `/healthz` · `/readyz`
- **Production Frontend Web URL:** `<FRONTEND_URL_PENDING_DEPLOYMENT>` *(placeholder — Vercel/Netlify deployment pending; production web and Android bundles compile cleanly)*

---

## Table of Contents

- [Project Overview](#project-overview)
- [Technology Stack](#technology-stack)
- [System Architecture](#system-architecture)
- [Primary Frontend Features (`mobile/`)](#primary-frontend-features-mobile)
- [Backend Architecture & Security](#backend-architecture--security)
- [Repository Structure](#repository-structure)
- [Local Development Setup](#local-development-setup)
- [Environment Variables Reference](#environment-variables-reference)
- [Testing, Linting & Production Builds](#testing-linting--production-builds)
- [Known Limitations & Verification Status](#known-limitations--verification-status)
- [Team Contributions & AI Acknowledgements](#team-contributions--ai-acknowledgements)

---

## Project Overview

Campus life often breaks down across disconnected tools:
- **WhatsApp groups** bury deadlines, lose official boundaries, and allow unverified members.
- **Google Forms** cannot safely lock event capacity, verify payments, or enforce cancellation/refund policies.
- **Spreadsheets** drift out of sync, overwrite edits without version history, and lack role-based access control.

**CampusLine** brings the entire campus workflow under one verified institutional roof:
- **Strict 4-Role Model:** `founder`, `college_admin`, `faculty`, and `student` — completely separate from delegated organisational positions (Faculty Coordinator, Faculty Advisor, Club Head, Vertical Head, Senior Core, Junior Core, Event QR Scanners).
- **Multi-Tenant Isolation:** Every college is strictly isolated via server-side RBAC and PostgreSQL Row-Level Security (`ENABLE` + `FORCE RLS`).
- **Scenic Primary Frontend (`mobile/`):** Neel’s custom-illustrated, animated Expo application is now the primary CampusLine frontend, wired directly to our production FastAPI `/api/v1` backend and Neon PostgreSQL `18.7` database. *(The earlier `app/` Expo Router client is preserved as a fallback and remains checked by GitHub Actions CI.)*

---

## Technology Stack

### Frontend (`mobile/` — Primary)
- **Expo** (`^58.1.5`) with **Expo Web** support (`expo export --platform web`)
- **React Native** (`0.88.2`) & **React** (`19.3.0`)
- **TypeScript** (`~6.0.3`, strict `tsc --noEmit`)
- **UI, Media & Utilities:** `react-native-svg`, `expo-linear-gradient`, `expo-haptics`, `expo-camera`, `expo-secure-store`, `@react-native-async-storage/async-storage`, `qrcode`, `react-native-web`

*(Fallback frontend in `app/`: Expo `~52.0.0`, React `18.3.1`, React Native `0.76.9`, Expo Router `~4.0.15`, TypeScript `^5.3.3`.)*

### Backend (`backend/`)
- **Python** `3.12` (managed with **`uv`** & locked `uv.lock`)
- **FastAPI** + **Uvicorn** (`--workers 1` for in-process WebSocket hubs)
- **SQLAlchemy** `2.x` & **Alembic** (`18` migrations: `0001` → `0018_rls_financial_hardening`)
- **PostgreSQL** `18` (`psycopg[binary]` `3.x`) with **Row-Level Security (`ENABLE` + `FORCE RLS`)**
- **Authentication & Crypto:** PyJWT (short-lived access + rotating refresh tokens), `argon2-cffi` password hashing, `cryptography` (**AES-256-GCM** encrypted file storage with per-record AAD)
- **Integrations & Processing:** `boto3` (S3-compatible Backblaze B2), `openpyxl` (CSV/XLSX bulk onboarding & exports), Pillow & NumPy (ID quality heuristics), `httpx`, Pydantic v2

### Infrastructure & Communication
- **Render:** Production backend API hosting (`https://campusline-api.onrender.com`)
- **Neon:** Managed PostgreSQL `18.7` (`neondb`, pooled `-pooler` URL for runtime `campusline_app` `NOBYPASSRLS`)
- **Backblaze B2:** Private S3-compatible bucket for AES-256-GCM encrypted `.enc` blobs
- **Gmail SMTP:** TLS email delivery for verification, password resets, activation, and onboarding *(with `local_file` JSON outbox for local development)*
- **Razorpay:** Payment order, hosted payment link, HMAC verification, refund, and webhook integration *(see [Known Limitations](#known-limitations--verification-status) regarding live credentials)*
- **REST APIs & WebSockets:** `234` FastAPI routes (`231` HTTP + `3` WebSocket: `/ws/sync`, `/ws/forums/{forum_id}`, `/ws/dm/{thread_id}`)
- **CI/CD:** GitHub Actions (`.github/workflows/ci.yml`) — `backend` (Ruff + PG18 + pytest), `frontend` (`app/` `tsc --noEmit`), and `docker` (Compose validation + image build)

---

## System Architecture

```mermaid
flowchart TD
    Mobile["Primary Frontend: mobile/\nExpo ~58 · React Native 0.88 · Web / Android / iOS"] -->|"REST /api/v1 + Bearer JWT\n(HTTPS)"| API["FastAPI Backend on Render\nhttps://campusline-api.onrender.com\nPython 3.12 · --workers 1"]
    Mobile -->|"WebSockets (wss://.../api/v1/ws/...)\nSync · Forums · DMs"| API
    API -->|"campusline_app (NOBYPASSRLS)\nSET LOCAL RLS GUCs"| Neon["Neon PostgreSQL 18.7\n67 tables · 66 FORCE RLS · 84 policies"]
    API -->|"AES-256-GCM (.enc blobs)\nboto3 path-style S3 API"| B2["Backblaze B2\nPrivate Encrypted Bucket"]
    API -->|"Verification · Reset · Onboarding"| SMTP["Gmail SMTP (TLS)\nor local_file outbox (dev)"]
    API -->|"HMAC-SHA256 · Webhooks\nNo mock fallback in prod"| Razorpay["Razorpay\nPayment Links & Orders"]
    Worker["Background Worker (app.worker)\nAdvisory Locks · --once supported"] --> Neon
    Worker --> SMTP
```

### Request & Data Flow
1. **Frontend → Backend:** `mobile/src/api/client.ts` targets `EXPO_PUBLIC_API_URL` (defaulting to `https://campusline-api.onrender.com/api/v1`), attaches Bearer JWTs, rotates refresh tokens automatically on `401`, derives `wss://` WebSocket URLs, handles `FormData` uploads, and caches Wallet tickets locally for offline viewing.
2. **Backend → Neon PostgreSQL:** Every request runs under the unprivileged **`campusline_app`** role (`rolsuper = false`, `rolbypassrls = false`) with transaction-scoped `SET LOCAL` RLS variables enforcing college, participant, and role isolation directly inside the database.
3. **Encrypted File Flow → Backblaze B2:** College IDs, avatars, club logos, event posters, and institution onboarding documents are encrypted with **AES-256-GCM** before upload. PostgreSQL stores only bare filenames (`{purpose}_{uuid}.enc`), and every authorized read is authenticated, decrypted server-side, and recorded in `id_file_access_logs`.

---

## Primary Frontend Features (`mobile/`)

Neel’s **`mobile/`** frontend brings a distinctive, playful travel-inspired visual identity to CampusLine — complete with light/dark sky modes, painterly backdrops, custom SVG artwork, and non-blocking animations — all integrated directly against our `/api/v1` API:

### Signature Visual Identity & Animations
- **Day/Night City & River Backdrop** (`CityRiverBackdrop.tsx`) with smooth 2.5D parallax.
- **Interactive Ferris Wheel Events Discovery** (`EventsFerrisWheelScreen.tsx`, `FrontFerrisWheelArt.tsx`) with edge-on glass pods, finger-following swipe momentum, haptic snaps, wheel navigation, and an accessible List View toggle.
- **Ticket Counter Clubs Experience** (`ClubsTicketCounterScreen.tsx`, `TicketCounterArt.tsx`) with layered perforated club ticket bunches and a skippable ticket tear-off animation.
- **Top-Down Station Platform & Departure Board** (`PlatformTrainTopView.tsx`) linking clubs to their forums and events.
- **Train Carriage Forum Chat** (`TrainChatModal.tsx`, `TrainCarriageArt.tsx`) featuring drifting panoramic carriage windows and a non-blocking **Paper Aeroplane** send animation.
- **Parachute Booking Confirmation** (`ParachuteBookingOverlay.tsx`) triggered on confirmed free or verified paid registrations.

### Implemented Functional Modules
- **Role-Based Authentication (`AuthScreen.tsx`, `AuthContext.tsx`):** Student and faculty registration against live `/auth/domains`, login, email verification, password reset request/confirm, bulk-invite account activation (`/auth/activate-account`), and runtime Server URL override modal. Zero hardcoded demo passwords or fake inboxes.
- **Institution Registration & Onboarding (`AuthScreen.tsx`, `FounderDashboardScreen.tsx`):** Public institution application form (`POST /institutions/applications`) remaining pending until Founder approval and primary admin appointment.
- **Student & Faculty Identity Verification (`VerificationScreen.tsx`):** Unified camera-only College ID capture (`POST /verification/id-check`, multipart `FormData`, no gallery upload, no selfie requirement, encrypted storage) plus status gating for unverified/pending/suspended accounts.
- **Club Discovery & Membership Applications (`ClubsTicketCounterScreen.tsx`):** Paginated `/clubs` search, open club instant join, application-mode clubs sending **`answers_json`** strictly matching `application_form_json`, club management modal (applications approval/rejection, payment disabling, role invitations, faculty coordinator handovers), and `college_admin`-only club creation.
- **Event Discovery, Creation & Management (`EventsFerrisWheelScreen.tsx`, `CreateEventModal.tsx`, `EventDetailModal.tsx`):** Category/date/price/participation/availability filtering, bookmarks, conflict-aware creation/drafting/publishing, editable registration sheets with version snapshots & safe restore, CSV/Excel/OD exports, and aggregate analytics.
- **Event Registration, QR Tickets & Attendance Verification (`EventDetailModal.tsx`, `WalletScreen.tsx`):** Free and paid registration, FIFO waitlist acceptance, cancellation, attendance sessions, signed QR check-in and manual check-in with audited student ID preview (`AuthImage`). `college_admin` accounts are strictly blocked from QR scanning.
- **Razorpay Payment Integration (`RazorpayCheckoutModal.tsx`):** Hosted Razorpay payment links (`/payments/link`), server-authoritative status polling with reconciliation (`/payments/status?reconcile=true`), and seat release on cancel (`/payments/fail`, `/payments/fest-fail`). Zero simulated payment confirmations.
- **Wallet & Calendar (`WalletScreen.tsx`, `CalendarScreen.tsx`):** Offline-cached Wallet displaying signed QR passes (`qrcode` + `QrCodeSvg`) and status badges; multi-scope Calendar (`college`, `personal`, `bookmarked`, `fests`, `responsibilities`).
- **Club Forums & Direct Messaging (`TrainChatModal.tsx`, `ChatsScreen.tsx`):** Real-time WebSocket club forums (student-only Open Club Forums, `private_visible`, `private_hidden`), recipient-specific forum invitations, message reporting, blocking, and email-style request-first 1:1 Direct Messaging (`/dm/search`, `/dm/requests`, `/dm/threads`, `/ws/dm/{id}`).
- **Notifications, Profiles & Teammates (`App.tsx`, `ProfileScreen.tsx`, `TeammatesModal.tsx`, `FestsModal.tsx`):** Notifications inbox with mark-read/read-all, editable extended profile with notification preferences and active club positions, student-only Teammate Finder posts/requests, and College Fests & tiered passes.
- **Founder & College Administration Dashboards (`FounderDashboardScreen.tsx`, `CollegeAdminModal.tsx`):** Founder governance (institution applications, audited ID review queue with `AuthImage`, reports, domains, users disable/restore, audit logs) and College Admin console (aggregate event overview, domains, faculty deactivation, student suspend/restore, private admin calendar entries).

---

## Backend Architecture & Security

- **REST API & Modular Routers:** `19` active routers across `21` modules in `backend/app/api/` exposing **`234` routes** (`231` HTTP + `3` WebSocket), documented live at `/docs`.
- **JWT Auth & Role-Based Authorization:** Argon2id password hashing, short-lived Bearer JWT access tokens, rotating refresh tokens, server-side `UserSession` revocation (with thread-safe immediate WebSocket disconnection on logout, password reset, or suspension), and rate limiting.
- **Database Schema & Migrations (`0001`–`0018`):** `67` tables (`66` application tables + `alembic_version`), `192` foreign keys, `277` indexes, evolving through `0018_rls_financial_hardening` (including single active primary `college_admin` constraint, `event_scanners`, `dm_requests`, explicit `fests.reg_close_at`, and RLS helper hardening).
- **Row-Level Security:** **`ENABLE` + `FORCE RLS`** on all `66` application tables with `84` policies. Runtime connects strictly as `campusline_app` (`NOBYPASSRLS`). `SECURITY DEFINER` helpers (`is_active_founder_recovery`, `is_open_club_forum`) have `PUBLIC` execute revoked and grant `EXECUTE` only to `campusline_app`. Open Club Forums are hidden from faculty and `college_admin` directly at the PostgreSQL layer.
- **Encryption & Secure File Storage:** AES-256-GCM encryption at rest with per-record AAD and SHA-256 ciphertext verification (`FILE_ENCRYPTION_KEY`, `EMAIL_PAYLOAD_ENCRYPTION_KEY`). Storage switches cleanly between `local` (dev) and `s3` (Backblaze B2 private bucket) with zero schema changes and redacted `404`/`503` error handling.
- **Audit Logging:** Immutable `audit_logs` and `id_file_access_logs` capture governance decisions, role/permission changes, payment transitions, and every private ID document access.
- **Payment Verification:** Canonical lock ordering (`Event → EventRegistration → PaymentOrder`), two-phase Razorpay network calls outside DB locks, HMAC-SHA256 signature validation, amount/currency verification on webhooks, and `reconcile=true` status checks. Production mode (`APP_ENV=production`) refuses mock payment fallback.
- **WebSockets:** Live `/ws/sync`, `/ws/forums/{forum_id}`, and `/ws/dm/{thread_id}` endpoints authenticated via JWT and kept decoupled from revoked sessions.
- **Background Worker (`app.worker`):** Advisory-locked periodic loop (`--once` supported) handling graduation sweeps, stale payment/waitlist expiry, 24-hour event reminders, and two-phase SMTP retry/backoff outside database row locks.

---

## Repository Structure

```text
CampusLine/
├── .env.example                 # Root Docker Compose + Expo env template
├── .github/workflows/ci.yml     # CI: backend (Ruff + PG18 + pytest), frontend (tsc), docker
├── DEPLOYMENT.md                # Production deployment & EAS build reference
├── docker-compose.yml           # PostgreSQL 18 Alpine, single-worker API, worker
├── docs/                        # Supporting technical docs & contracts
├── backend/
│   ├── Dockerfile               # Python 3.12-slim, uv sync --frozen --no-dev, --workers 1
│   ├── .env.example             # Backend environment template (no secrets)
│   ├── pyproject.toml           # Backend dependencies & Ruff/pytest config
│   ├── uv.lock                  # Locked backend dependencies
│   ├── alembic.ini & alembic/   # Migrations 0001 -> 0018_rls_financial_hardening
│   ├── app/
│   │   ├── api/                 # 19 active routers (234 routes)
│   │   ├── core/                # config, database, encryption, rate_limit, security
│   │   ├── models/              # SQLAlchemy 2 ORM models
│   │   ├── schemas/             # Pydantic v2 schemas
│   │   ├── services/            # file_storage, email_service, razorpay_service, qr_signing,
│   │   │                        # club_authz, sync_hub, id_checker, audit
│   │   ├── bootstrap_db.py      # Creates campusline_app (NOBYPASSRLS) + helper grants
│   │   ├── main.py              # FastAPI entrypoint
│   │   └── worker.py            # Advisory-locked background worker (--once supported)
│   └── tests/                   # Automated test suite (PG18 RLS + API + hardening)
├── mobile/                      # PRIMARY FRONTEND — Neel's scenic Expo ~58 / RN 0.88 / TS app
│   ├── .env.example             # EXPO_PUBLIC_API_URL=https://campusline-api.onrender.com/api/v1
│   ├── app.json                 # Expo config, URL scheme, camera permissions
│   ├── package.json             # start, android, ios, web, build:web, typecheck
│   ├── App.tsx                  # Auth/role gate (4 roles), 6-tab bar, notifications
│   └── src/
│       ├── api/client.ts        # /api/v1 HTTP/WS client, refresh rotation, offline wallet cache
│       ├── context/AuthContext.tsx # 4-role state & college-verification helpers
│       ├── theme/ThemeContext.tsx  # Light/dark scenic palettes
│       ├── components/          # AuthImage, QrCodeSvg, RazorpayCheckoutModal, art/
│       └── screens/             # 15 integrated screens & modals
└── app/                         # Earlier Expo ~52 / Expo Router frontend (preserved fallback + CI)
```

---

## Local Development Setup

### Prerequisites
- **Python `3.12`** and **`uv`**
- **PostgreSQL `18`** (local install or Docker Compose)
- **Node.js `20+`** and **`npm`**

### 1. Backend Local Setup (`backend/`)

```powershell
git clone https://github.com/sruthi-builds/CampusLine.git
cd CampusLine\backend

# Install locked dependencies (including dev/test tools)
uv sync --frozen --extra dev

# Create local env file from template and fill in local values
Copy-Item .env.example .env

# Run migrations FIRST, then bootstrap campusline_app (NOBYPASSRLS) + RLS helper grants
uv run alembic upgrade head
uv run python -m app.bootstrap_db

# Start FastAPI (single worker required while WebSocket hubs are in-process)
uv run uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 1
```

Optional background worker (in a second terminal):

```powershell
cd backend
uv run python -m app.worker         # continuous loop
# or run one sweep:
uv run python -m app.worker --once
```

*(Alternatively, run PostgreSQL 18 + API + worker with Docker Compose from the repository root via `docker compose up -d postgres`, then run `alembic upgrade head` and `python -m app.bootstrap_db` via `docker compose run --rm --no-deps api ...`, then `docker compose up -d --build api worker`. Never run `app.seed` against existing or production databases.)*

### 2. Primary Frontend Setup (`mobile/`)

```powershell
cd mobile

# Configure environment variable (defaults to production Render backend)
Copy-Item .env.example .env
# Default in .env.example:
#   EXPO_PUBLIC_API_URL=https://campusline-api.onrender.com/api/v1
# For a local backend on a phone over Wi-Fi, set:
#   EXPO_PUBLIC_API_URL=http://<YOUR_LAN_IP>:8000/api/v1

npm ci
```

### 3. Running Web & Android (`mobile/`)

Verified scripts from [mobile/package.json](mobile/package.json):

```powershell
cd mobile

# Start interactive Expo dev server (Expo Go / simulator / press w for web)
npm start

# Run directly on web dev server
npm run web

# Build native Android app locally (requires Android SDK / emulator or device)
npm run android
# Or export a standalone Android Hermes JS bundle:
npx expo export --platform android --output-dir dist-android

# Build production static web bundle -> mobile/dist
npm run build:web
```

> **Note for Expo Go on campus/corporate Wi-Fi:** When pointing to a local backend, client isolation on shared Wi-Fi may block phone-to-laptop traffic; use a personal hotspot or the production Render backend URL.

---

## Environment Variables Reference

Copy [backend/.env.example](backend/.env.example) → `backend/.env` and [mobile/.env.example](mobile/.env.example) → `mobile/.env`. **Never commit `.env` files, API keys, passwords, encryption keys, or database dumps.**

| Scope | Variables | Purpose |
| :--- | :--- | :--- |
| **Frontend (`mobile/`)** | `EXPO_PUBLIC_API_URL` | Base API URL (`https://campusline-api.onrender.com/api/v1`); WebSocket URLs derive automatically (`wss://...`) |
| **Core & CORS** | `APP_ENV`, `APP_NAME`, `DEBUG`, `PUBLIC_APP_URL`, `API_PREFIX`, `CORS_ORIGINS` | Strict validation & no mock payments outside `{development, dev, local, test}` |
| **Database** | `DATABASE_MIGRATION_URL`, `DATABASE_URL`, `APP_DB_ROLE_PASSWORD`, `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | Direct URL for migrations/bootstrap; pooled (`-pooler`) URL with `campusline_app` for runtime |
| **Auth & Signing** | `JWT_SECRET`, `JWT_ALGORITHM`, `ACCESS_TOKEN_MINUTES`, `REFRESH_TOKEN_DAYS`, `AUTH_RATE_LIMIT_PER_MIN`, `QR_SIGNING_SECRET` | `JWT_SECRET` and `QR_SIGNING_SECRET` (≥32 chars) mandatory in production |
| **Encryption** | `FILE_ENCRYPTION_KEY`, `EMAIL_PAYLOAD_ENCRYPTION_KEY` | Base64-encoded 32-byte AES-256-GCM keys (never rotate if existing `.enc` blobs must stay readable) |
| **Storage** | `STORAGE_BACKEND`, `LOCAL_STORAGE_DIR`, `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT_URL`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | `local` (dev) or `s3` (private Backblaze B2 bucket in prod) |
| **Email** | `EMAIL_BACKEND`, `MAIL_OUTBOX_DIR`, `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_USE_TLS` | `local_file` (dev) or `smtp` (Gmail SMTP App Password with TLS) |
| **Payments** | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `PAYMENT_HOLD_MINUTES`, `WAITLIST_OFFER_MINUTES` | Required for live/test Razorpay checkout; no mock fallback in production |
| **Worker & Optional** | `GRADUATION_CUTOFF_MONTH`, `GRADUATION_CUTOFF_DAY`, `WORKER_POLL_SECONDS`, `REDIS_URL`, `EXPO_PUSH_ACCESS_TOKEN` | Worker scheduling & reserved multi-worker / push config |

---

## Testing, Linting & Production Builds

```powershell
# Backend lint & tests (tests run PG18 RLS/migrations when TEST_DATABASE_* vars are configured)
cd backend
uv run ruff check app tests
uv run pytest -q --tb=short

# Primary frontend (mobile/) typecheck & production web build
cd ..\mobile
npm ci
npm run typecheck    # tsc --noEmit
npm run build:web    # expo export --platform web -> mobile/dist

# Fallback frontend (app/) typecheck (checked by CI frontend job)
cd ..\app
npm ci
npm run typecheck
```

---

## Known Limitations & Verification Status

To remain completely transparent with judges and collaborators:

- **Production frontend web deployment:** The `mobile/dist` static bundle and `mobile/vercel.json` SPA config are ready locally, but **no live public frontend URL exists yet** (no hosting CLI/credentials are configured in this workspace). Once deployed, its origin must be added to Render’s `CORS_ORIGINS`.
- **Physical Android device testing:** The Android Hermes bundle compiles cleanly (`860` modules, `2.5MB` `.hbc`), but end-to-end QA on physical Android/iOS hardware (camera capture, WebSocket reconnects, QR gate scanning, haptics) is still pending.
- **Live Razorpay payment verification:** Order creation, HMAC verification, hosted payment links, reconciliation, and webhook hardening are implemented, and production refuses mock fallback (`HTTP 503` if keys are missing), but **live Razorpay credentials and real-money transactions have not been verified**.
- **Background worker deployment:** `app.worker` is implemented and tested locally (advisory locks, `--once` mode, two-phase SMTP), while deploying it as a separate Render worker or cron job remains pending.
- **Outbound email & push notifications:** Gmail SMTP adapter is implemented (`smtp` / `local_file`), though outbound SMTP delivery from Render and APNs/FCM push credentials remain pending live verification.
- **Single API worker constraint:** In-process WebSocket hubs (`SyncHub`, `_RoomHub`) require `--workers 1` until Redis pub/sub is introduced for multi-replica scaling.
- **ID check heuristics:** `id_checker.py` applies deterministic blur/glare/dimension checks rather than neural OCR or face-matching ML.
- **Compact `mobile/` UI scope notes:** Ad-hoc non-club group chats are intentionally replaced by **Club Forums** on `/api/v1`. Bulk CSV/Excel student import UI, institution supporting-document upload UI, and separate avatar picker UI exist in the backend API (and legacy `app/`), and are not yet surfaced inside `mobile/`’s compact modals.
- **Legacy CI alignment:** The GitHub Actions `frontend` job currently typechecks `app/`; migrating CI to also typecheck `mobile/` is a natural next step.

---

## Team Contributions & AI Acknowledgements

CampusLine was developed by the human project team, with distinct ownership across frontend and backend systems:

- **Human Team:** Collaborated on product architecture, backend engineering, PostgreSQL RLS and security hardening, Neon/Render/Backblaze B2 deployment, frontend integration, QA, and documentation.
- **Neel:** Contributed the original **`mobile/`** frontend design, screen architecture, custom artwork, scenic visual identity, and animations (Ferris wheel events, ticket counter clubs, departure board, train carriage chat, paper aeroplane flight, and parachute booking confirmation), which were integrated and adapted to our production `/api/v1` backend.
- **AI-Assisted Development Tools:** **ChatGPT** and **Google Antigravity** were used as AI-assisted development tools to support the team with:
  - Planning and architecture discussions
  - Code generation and development assistance
  - API integration and debugging
  - Testing assistance
  - Documentation and deployment guidance

All AI-assisted suggestions were reviewed, adapted, verified, and controlled by the human team. AI tools assisted the team and are **not** credited as independent developers or as having built the entire project.
