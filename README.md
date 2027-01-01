# CampusLine

**CampusLine** is a multi-college campus operations platform that unifies clubs, forums, events, fest ticketing, signed QR passes, OD attendance tracking, direct messaging, and verified student identity into a single system. It replaces fragmented WhatsApp groups, Google Forms, and manual spreadsheets with a **FastAPI + PostgreSQL 18 (Row-Level Security)** backend and an **Expo React Native + Three.js** client supporting Web, iOS, and Android.

- **Live Web Application (Vercel):** https://campusline-frontend.vercel.app
- **Live Backend API (Render):** https://campusline-api.onrender.com/api/v1
  - Health probe: https://campusline-api.onrender.com/healthz
  - Readiness probe: https://campusline-api.onrender.com/readyz
- **GitHub Repository:** https://github.com/sruthi-builds/CampusLine

---

## Project Overview

College campuses rely on disconnected tools that break down at scale:
- **WhatsApp groups** bury deadlines, leak non-college accounts, and mix casual chat with official announcements.
- **Google Forms** cannot enforce atomic seat limits, prevent duplicate payments, or manage waitlists and cancellations safely.
- **Spreadsheets** lose audit history on accidental edits and lack role-based access control.

CampusLine solves this with strict multi-tenant college isolation, server-side role-based access control (RBAC), and PostgreSQL Row-Level Security (`FORCE ROW LEVEL SECURITY`):

| Role | Scope & Core Workflows |
| :--- | :--- |
| **Student** | Domain-gated registration, camera college ID verification, personal Identity QR (`clid1.`), club discovery/joining/applications, event & fest registration, Razorpay test-mode pass checkout, offline-ready Wallet QR tickets, personal calendar, teammate finder, forums, and direct messages. |
| **Club Head** | Appointed via consent-based invitation after Faculty Coordinator acceptance; manages verticals/teams, invites vertical members, creates/manages club events, and scans Student Identity QRs to verify student details and encrypted college ID photographs. |
| **Faculty Coordinator / Advisor** | Accepts/declines club coordinator appointments (triggering automatic designated Club Head invitations), oversees clubs and forums, creates/manages events and fests, reviews student registrations, and exports CSV/XLSX/OD sheets. Blocked by PostgreSQL RLS from student-only Open Club Forums. |
| **College Admin** | Single active primary administrator per college (enforced at the database level); creates clubs and fests, designates faculty coordinators and club heads, manages approved email domains, runs bulk CSV/Excel student onboarding, manages student/faculty status, and maintains the college admin calendar. |
| **Founder** | Platform-level governance through the Campus Observatory console: reviews public institution onboarding applications, appoints/replaces/revokes primary college admins, suspends/resumes college verification, manages domains, resolves safety reports, disables/restores accounts, and inspects audit logs. |

> **Implementation Status:** Core workflows across authentication, club lifecycle, events, fests, Razorpay test-mode checkout, QR attendance, Student Identity QR scanning, forums, DMs, calendars, encrypted storage, and governance dashboards are implemented and verified through automated tests (`18+` backend test modules, Ruff, TypeScript, and Metro web build). See [Current Limitations](#current-limitations) for items not yet exercised live on physical hardware or still in open PRs.

---

## Key Features

### Student Experience
- **Domain-Gated Onboarding & Verification:** College email domain verification, camera college ID capture, separate non-ID profile avatar support, and status gating (`pending_id` → `id_review` → `active`).
- **CampusLine Student Identity QR:** Signed, zero-PII `clid1.` QR code displayed on the student Profile screen for instant Club Head verification.
- **Discovery & Personal Tools:** Interactive 3D Events Ferris Wheel, 3D Train Ticket Counter for Clubs, personal calendar, teammate finder, and offline-capable Ticket Wallet.

### Clubs & Club Management
- **Multi-Stage Approval & Visibility:** College Admins create clubs with designated Faculty Coordinators and Club Heads. When a Faculty Coordinator accepts, the backend automatically sends `club_head` invitations and notifications. Once all required Club Heads accept, the club becomes visible immediately.
- **Post-Visibility Verticals:** Club Heads create verticals/teams and invite members after club visibility without blocking discovery.
- **Custom Application Forms:** Dynamic `application_form_json` builder and validated application submissions/approvals.

### Events & Fests
- **Scheduling & Conflict Detection:** Explicit fest date ranges, registration close deadlines (`reg_close_at`), sub-events, seat capacity locking, and FIFO waitlists.
- **Registration & Exports:** Registration sheet snapshots/restores and CSV/XLSX/OD attendance exports.

### Fest Passes & Payments
- **Razorpay Integration (Test Mode):** Server-side order creation, HMAC signature verification, idempotent pass issuance (`clfp1.` QR tokens), and webhook reconciliation.
- **Concurrency Safety:** Database locks and unique constraints prevent duplicate active confirmed passes while allowing retries after failed or cancelled attempts.

### Student Identity Verification & QR Scanning
- **Event & Fest Gate Scanners:** Authorized staff scan `cl1.` event tickets and `clfp1.` fest passes with duplicate check-in prevention.
- **Club Head Student Identity Scanner:** Active Club Heads scan a student's `clid1.` QR (camera or manual token fallback) to retrieve verified student details and stream the decrypted `id_card` image with `Cache-Control: no-store, private` and `IDFileAccessLog` auditing.

### Faculty Workspace, College Admin & Founder Dashboards
- **Faculty Workspace:** Dedicated hub for pending coordinator/advisor/handover invitations, club oversight, event management, and faculty coordination forums.
- **College Admin Dashboard:** Bulk student CSV/Excel import preview/commit, domain management, student/faculty lifecycle controls, and admin calendar management.
- **Founder Observatory:** Institution onboarding review, primary admin delegation, verification suspension, user disable/restore, report resolution, and audit log inspection.

### Communication, Forums, DMs & Calendar
- **Forums & Live Chat:** Club-scoped public, `private_visible`, and `private_hidden` forums with WebSocket rooms (`/ws/forums`) and PostgreSQL RLS protecting student-only Open Club Forums from staff.
- **Direct Messaging:** Consent-based DM requests, user blocking, message reporting, and real-time `/ws/dm` threads.
- **Cross-Portal Sync & Calendar:** Unified `/ws/sync` domain invalidation, notification preferences, 24-hour event reminders, and personal + college admin calendars.

---

## Technology Stack

| Layer | Technologies | Purpose |
| :--- | :--- | :--- |
| **Frontend** | Expo (`~58`), React Native (`0.88`), React (`19.3`), TypeScript (`~6.0`), Three.js (`0.174`), `expo-gl`, `expo-camera`, `expo-secure-store`, `react-native-svg`, `qrcode` | Cross-platform Web, iOS, and Android client with 3D scenes, QR rendering/scanning, and token storage |
| **Backend** | Python `3.12`, FastAPI, Uvicorn (`--workers 1`), SQLAlchemy `2.0`, Pydantic v2, `uv`, `openpyxl` | REST API (`244` OpenAPI routes), WebSocket hubs, background worker, and XLSX/OD exports |
| **Database** | PostgreSQL `18`, Alembic (`0021_club_designated_heads`), `psycopg[binary]` | Multi-college relational data with `FORCE ROW LEVEL SECURITY` (`campusline_app` `NOBYPASSRLS`) |
| **Auth & Security** | `PyJWT` (HS256), `argon2-cffi` (Argon2id), `cryptography` (AES-256-GCM), HMAC-SHA256 | Session-backed JWTs, password hashing, encrypted ID/media blobs, and signed QR payloads |
| **File Storage** | `boto3` (S3-compatible API) / Local filesystem | Encrypted `.enc` blob storage on Backblaze B2 (production) or local disk (development) |
| **Payments** | Razorpay REST API + HMAC-SHA256 webhooks | Order creation, signature verification, `reconcile=true` status checks, and idempotent webhooks |
| **Hosting** | Vercel (Frontend), Render (Backend), Neon (PostgreSQL 18.7), Backblaze B2 (Storage) | Managed cloud deployment for web client, API, database, and private storage |

---

## System Architecture

```mermaid
flowchart TD
    Client["Expo Client (Web / iOS / Android)\nfrontend/ · React Native + Three.js"] -->|REST + Bearer JWT| API["FastAPI Backend (Render)\nPython 3.12 + SQLAlchemy 2 (--workers 1)"]
    Client -->|"WebSocket (/ws/sync, /ws/forums, /ws/dm)"| API
    API -->|"campusline_app (NOBYPASSRLS)\nSET LOCAL RLS Context"| DB["PostgreSQL 18 (Neon / Local)\nAlembic 0021 · FORCE RLS"]
    API -->|"AES-256-GCM (.enc)"| Storage["Backblaze B2 Private Bucket (S3)\nor Local Disk (dev)"]
    API -->|"HMAC-SHA256 / Webhooks"| Razorpay["Razorpay (Test Mode / Prod)"]
    API -->|"SMTP / local_file outbox"| Email["Email Service"]
    Worker["Background Worker (app.worker)"] --> DB
```

- **`frontend/` (Active Application):** The active Expo React Native / Web application (`App.tsx`, `src/screens/`, `src/components/`, `src/api/services/`, `src/graphics3d/`).
- **`app/` (Preserved Legacy Frontend):** Earlier Expo Router codebase retained in the repository for reference; not the active deployed client.

---

## Repository Structure

```text
CampusLine/
├── .github/workflows/ci.yml       # CI: Backend (Ruff + PG18 + pytest), Frontend (typecheck + web build), Docker
├── DEPLOYMENT.md                  # Cloud deployment reference (Neon, Render, Backblaze B2, Expo/Vercel)
├── docker-compose.yml             # Local PostgreSQL 18, FastAPI API (--workers 1), and worker
├── README.md
├── app/                           # Preserved legacy Expo Router frontend (inactive)
├── backend/
│   ├── Dockerfile                 # Python 3.12-slim + uv sync --frozen --no-dev
│   ├── .env.example               # Backend environment template (no secrets)
│   ├── pyproject.toml             # Python dependencies, Ruff, and pytest configuration
│   ├── uv.lock                    # Locked dependency graph
│   ├── alembic.ini & alembic/     # 21 migrations (0001 -> 0021_club_designated_heads)
│   ├── app/
│   │   ├── api/                   # FastAPI routers (auth, clubs, events, payments, wallet, workflows, etc.)
│   │   ├── core/                  # config, database (RLS), encryption, rate_limit, security
│   │   ├── models/                # SQLAlchemy ORM models (stage1..stage4)
│   │   ├── schemas/               # Pydantic v2 request/response schemas
│   │   ├── services/              # file_storage, email_service, razorpay_service, qr_signing, club_lifecycle, etc.
│   │   ├── bootstrap_db.py        # Creates restricted campusline_app (NOBYPASSRLS) role + RLS helper grants
│   │   ├── main.py                # FastAPI entrypoint
│   │   └── worker.py              # Advisory-locked background worker
│   └── tests/                     # Backend unit, integration, RLS, and lifecycle test suites
├── docs/                          # MAC_IOS_DEVELOPMENT.md, STAGE2_API_CONTRACTS.md, migrations_draft/
└── frontend/                      # Active Expo React Native + Web + Three.js application
    ├── App.tsx                    # Main navigation shell, role gating, tabs, and shared modals
    ├── .env.example               # Frontend environment template (EXPO_PUBLIC_API_URL)
    ├── package.json               # Scripts: start, web, build:web, typecheck, android, ios
    ├── vercel.json                # SPA rewrite rules and security headers for Vercel
    ├── assets/                    # 3D .glb models, HDRI .cub environments, and spatial audio
    └── src/
        ├── api/                   # HTTP client, multipart uploader, and 12 API service modules
        ├── components/            # AuthImage, QrCodeSvg, LiquidGlass, QR scanner modals, 3D views
        ├── context/               # AuthContext, SyncContext, GraphicsSettingsContext
        ├── graphics3d/            # Three.js scenes and asset preloading
        ├── screens/               # Role dashboards, modals, events, clubs, calendar, wallet, chats, profile
        ├── theme/                 # Light/dark theme tokens and context
        └── utils/                 # Helper utilities
```

---

## Prerequisites

- **Python:** `3.12` (`>=3.12,<3.13` per `backend/pyproject.toml`)
- **uv:** Python package manager (`https://docs.astral.sh/uv/`) — or `pip` with a Python 3.12 virtual environment
- **PostgreSQL:** `18.x` (local installation or Docker via `docker-compose.yml`)
- **Node.js & npm:** Node.js `20` (as used in CI) and `npm`
- **Optional (Native Mobile Only):** Android Studio / Android SDK (`npm run android`) or Xcode on macOS (`npm run ios`), plus `eas-cli` for native builds

---

## Environment Configuration

Never commit real `.env` files, passwords, database URLs, encryption keys, or API keys.

### 1. Backend (`backend/.env`)

Copy the template:

```bash
cp backend/.env.example backend/.env
```

On Windows PowerShell:

```powershell
Copy-Item backend\.env.example backend\.env
```

Key variables from `backend/.env.example`:

| Variable | Local Development | Production / External Integrations |
| :--- | :--- | :--- |
| `APP_ENV` | `development` | `production` (enforces strict secret validation at startup) |
| `PUBLIC_APP_URL` | `http://localhost:8081` | `https://campusline-frontend.vercel.app` |
| `CORS_ORIGINS` | `http://localhost:8081,http://localhost:19006,http://localhost:3000` | Comma-separated allowed frontend origins |
| `DATABASE_MIGRATION_URL` | `postgresql+psycopg://postgres:<pass>@127.0.0.1:5432/campusline` | Direct (unpooled) owner URL for Alembic & `bootstrap_db` |
| `DATABASE_URL` | `postgresql+psycopg://campusline_app:<app_pass>@127.0.0.1:5432/campusline` | Pooled runtime URL for restricted `campusline_app` (`NOBYPASSRLS`) |
| `APP_DB_ROLE_PASSWORD` | Password assigned to `campusline_app` by `bootstrap_db` | Must match `DATABASE_URL` password |
| `JWT_SECRET` | Random `>=32` char string | Required strong random secret (`>=32` chars) |
| `QR_SIGNING_SECRET` | Optional in dev (derives from `JWT_SECRET`) | Required strong random secret (`>=32` chars) |
| `FILE_ENCRYPTION_KEY` | Base64-encoded 32-byte key | Required Base64 32-byte key (AES-256-GCM) |
| `EMAIL_PAYLOAD_ENCRYPTION_KEY` | Base64-encoded 32-byte key | Required Base64 32-byte key (AES-256-GCM) |
| `STORAGE_BACKEND` | `local` (`./storage/encrypted_files`) | `s3` + `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT_URL`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` |
| `EMAIL_BACKEND` | `local_file` (writes JSON emails to `./storage/mail_outbox`) | `smtp` + `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_USE_TLS`, `EMAIL_FROM` |
| `RAZORPAY_MODE` | `test` | `test` or `live` + `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` |

Generate safe local encryption keys and secrets:

```bash
python -c "import os, base64; print(base64.b64encode(os.urandom(32)).decode())"
python -c "import secrets; print(secrets.token_hex(32))"
```

### 2. Frontend (`frontend/.env`)

Copy `frontend/.env.example` to `frontend/.env`:

```bash
cp frontend/.env.example frontend/.env
```

On Windows PowerShell:

```powershell
Copy-Item frontend\.env.example frontend\.env
```

| Variable | Description |
| :--- | :--- |
| `EXPO_PUBLIC_API_URL` | Backend API base URL. Set to `http://localhost:8000/api/v1` when running the backend locally, or `https://campusline-api.onrender.com/api/v1` for the deployed backend. |

> Never place backend secrets, database URLs, or encryption keys in `frontend/.env` — all `EXPO_PUBLIC_*` values are bundled into client builds.

---

## Local Installation and Setup

### 1. Clone the Repository

```bash
git clone https://github.com/sruthi-builds/CampusLine.git
cd CampusLine
```

### 2. Backend Setup

```bash
cd backend
uv sync --frozen --extra dev
```

*(Or using standard `venv` + `pip` with Python 3.12: `python -m venv .venv`, activate it, and run `pip install -e ".[dev]"`.)*

Create a local PostgreSQL 18 database named `campusline`, configure `backend/.env`, then run migrations and bootstrap the `campusline_app` (`NOBYPASSRLS`) runtime role:

```bash
uv run alembic upgrade head
uv run python -m app.bootstrap_db
```

### 3. Frontend Setup

In a new terminal:

```bash
cd frontend
npm install
```

Ensure `frontend/.env` points `EXPO_PUBLIC_API_URL` to `http://localhost:8000/api/v1` for local API testing.

---

## Running the Application

### 1. Start the Backend API

From `backend/` (single worker is required while WebSocket hubs are in-process):

```bash
uv run uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 1
```

Optional background worker (for queued notifications, reminders, and hold expiry):

```bash
uv run python -m app.worker
```

Verify the backend locally:
- Health check: `http://localhost:8000/healthz`
- Readiness check (database connectivity): `http://localhost:8000/readyz`
- Interactive OpenAPI docs: `http://localhost:8000/docs`

### 2. Start the Frontend (Web & Mobile)

From `frontend/`:

```bash
npm run web
```

- Open the local Expo web URL printed in the terminal (typically `http://localhost:8081`).
- You can verify API connectivity from the **Server** button on the CampusLine login screen.

#### Mobile Development (Expo Development Builds vs. Expo Go)

`frontend/app.json` configures `expo-dev-client`, `expo-camera`, `expo-gl`, `expo-secure-store`, and a custom native plugin (`./plugins/withCampusLineIOS27SceneLifecycle`). Because of these native modules and custom config plugins, **Expo Development Builds** are recommended over Expo Go for full iOS/Android support:

- **Android (requires Android Studio, Android SDK, and an emulator or USB-debugging device):**
  ```bash
  cd frontend
  npm run android
  ```
- **iOS (macOS only; requires Xcode and CocoaPods):**
  ```bash
  cd frontend
  npm run ios
  ```
- **Expo Metro Bundler (for an already-installed Development Build or compatible Expo Go client):**
  ```bash
  cd frontend
  npm start
  ```

### Alternative: Docker Compose (Backend + PostgreSQL 18 + Worker)

`docker-compose.yml` uses **two** environment files:
1. `backend/.env` (loaded via `env_file` for `api` and `worker`).
2. A git-ignored root `.env` next to `docker-compose.yml` (copied from the root `.env.example`) containing:
   - `POSTGRES_DB` (default `campusline`)
   - `POSTGRES_USER` (default `postgres`)
   - `POSTGRES_PASSWORD` (required)
   - `APP_DB_ROLE_PASSWORD` (required)

Start the services in order for a fresh local database:

```bash
cp .env.example .env
cp backend/.env.example backend/.env
# Fill in required passwords/secrets in .env and backend/.env

docker compose up -d postgres
docker compose run --rm --no-deps api alembic upgrade head
docker compose run --rm --no-deps api python -m app.bootstrap_db
docker compose up -d --build api worker
```

Verify the containers and health probes:

```bash
docker compose ps
curl http://localhost:8000/healthz
curl http://localhost:8000/readyz
```

---

## Database and Migrations

CampusLine uses **PostgreSQL 18** with **Alembic** (`backend/alembic/versions/`).
- **Current production migration revision:** `0021_club_designated_heads`
- Always configure a dedicated local database (`campusline`) for development — never point local tools at the production Neon database.
- Safe local commands from `backend/`:
  - Check current revision: `uv run alembic current`
  - Upgrade local database to latest: `uv run alembic upgrade head`
  - Ensure `campusline_app` (`NOBYPASSRLS`) and RLS helper grants exist: `uv run python -m app.bootstrap_db`

---

## Testing and Code Quality

### Backend (from `backend/`)

```bash
# Lint with Ruff
uv run ruff check app tests

# Run test suite (SQLite unit/API tests run by default; PostgreSQL RLS/migration tests
# run when TEST_*_URL environment variables point to an isolated PostgreSQL 18 test DB)
uv run pytest -q
```

> **Command Verification Status:**
> - **Executed & passed in this environment:** `uv run ruff check app tests`, `uv run pytest -q` (SQLite suites), `npm run typecheck`, `npm run build:web`.
> - **Verified against project configuration (`docker-compose.yml`, `frontend/package.json`, `.github/workflows/ci.yml`):** `docker compose ...`, `npm run android`, `npm run ios`, `npm start`.
> - **Requires manual/hardware verification:** Physical iOS/Android `CameraView` scanning, local Docker Compose full stack run, and live authenticated production walkthroughs.

### Frontend (from `frontend/`)

```bash
# TypeScript typecheck
npm run typecheck

# Production web bundle export (outputs to frontend/dist/)
npm run build:web
```

---

## Deployment

CampusLine's live production deployment uses:
- **Frontend (`https://campusline-frontend.vercel.app`):** Deployed on **Vercel** from `frontend/` (`npm run build:web`, `frontend/vercel.json` SPA routing and security headers).
- **Backend (`https://campusline-api.onrender.com`):** Deployed on **Render** using `backend/Dockerfile` (`uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 1`).
- **Database:** **Neon PostgreSQL 18.7** (`neondb`, revision `0021_club_designated_heads`, pooled `campusline_app` URL for runtime, direct unpooled URL for migrations).
- **Encrypted File Storage:** **Backblaze B2** private S3-compatible bucket (`STORAGE_BACKEND=s3`).

To deploy your own fork, provision your own Neon, Render, Vercel, Backblaze B2, and Razorpay accounts and configure all secrets in each provider's environment settings.

---

## Security

- **Authentication & Sessions:** Argon2id password hashing (`argon2-cffi`), short-lived HS256 JWT access tokens, rotating refresh tokens, rate limiting on auth endpoints, and immediate WebSocket disconnection on logout/password reset.
- **Role-Based Access Control & PostgreSQL RLS:** Primary account roles (`student`, `faculty`, `college_admin`, `founder`) are separated from delegated club positions (`club_head`, `faculty_coordinator`, etc.) and enforced via both FastAPI dependencies and PostgreSQL `FORCE ROW LEVEL SECURITY` (`campusline_app` with `NOBYPASSRLS`).
- **Encrypted File Storage & ID Privacy:** College ID documents and media are encrypted at rest with **AES-256-GCM** using authenticated associated data (AAD). Student ID photos are never exposed via public URLs, are streamed with `Cache-Control: no-store, private`, and every view writes an `IDFileAccessLog` audit record.
- **Signed QR Tokens:** Event tickets (`cl1.`), fest passes (`clfp1.`), and student identity QRs (`clid1.`) use HMAC-SHA256 with constant-time `hmac.compare_digest` verification and zero PII in `clid1.` payloads.
- **Payment Integrity:** Razorpay order creation, payment signature verification, and webhook handling enforce server-side validation and atomic DB locking before issuing confirmed passes.

---

## Current Limitations

- **Physical Mobile Camera Scanning:** `CameraView` QR scanning for event tickets, fest passes, and student identity QRs is verified through TypeScript, Metro web export, and backend API tests with a manual token fallback on web, but has not yet been fully verified on physical iOS/Android hardware.
- **Live Authenticated Production Walkthroughs:** Production health, readiness, web asset loading, and unauthenticated route guards have been verified live, while full authenticated end-to-end journeys were verified primarily via automated test suites rather than live production mutations (to preserve real database records).
- **Forgot-Password Email Delivery:** Enhanced Gmail API OAuth email delivery and `/reset-password?token=...` web link auto-handling are staged in an open, unmerged PR (**PR #23**) and are not yet deployed to live production.

---

## AI Assistance and Acknowledgements

During the development of CampusLine, the student development team used AI tools for productivity and engineering support:
- **ChatGPT (OpenAI):** Assisted with brainstorming, technical explanations, planning, debugging guidance, architecture discussions, and development support.
- **Google Antigravity:** Used for AI-assisted coding, implementation support, code analysis, and development workflows.

All system design, product decisions, integration, testing, and final responsibility belong to the student development team.

---

## Contributors

1. **Neel Krish Bala**
2. **Sruthi Nalamothu**

---

## Conclusion

CampusLine brings verified campus identity, club governance, event and fest ticketing, real-time communication, and institutional administration into one cohesive, security-hardened platform built for modern colleges.
