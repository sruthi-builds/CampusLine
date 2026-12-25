# CampusLine (Stage 1)

A multi-college platform for campus clubs and events — replacing WhatsApp groups, Google Forms, and spreadsheets. Built as a hackathon entry with a **FastAPI + PostgreSQL + WebSockets + background worker** backend and a single **Expo (React Native, TypeScript)** codebase for iPhone, Android, and web.

> **Repository location:** `SCC/campusline` (completely separate Git repository; does not modify or reuse anything from `swiggy-bounty-hunt`).

---

## Problem & Why Current Tools Fail
- **WhatsApp groups** bury deadlines, leak non-college accounts, and mix casual chat with official announcements.
- **Google Forms** cannot safely lock seats, prevent duplicate payments, or enforce cancellation/refund rules.
- **Spreadsheets** lose history on accidental edits, drift out of sync with real payments, and have zero role-based access control.

**CampusLine** consolidates verified campus identity, clubs, forums, events, payments, tickets, OD attendance, and safety into one multi-college system with server-side permissions and PostgreSQL Row-Level Security (RLS).

---

## Stage 1 Status Matrix (Honest Transparency)

| Area | Status | Details |
|---|---|---|
| FastAPI backend scaffold & env config | **Implemented & Tested** | `backend/app/`, Python 3.12 (`uv`), zero hardcoded prod secrets |
| PostgreSQL 16-compatible schema & Alembic migration | **Implemented** (live PG apply **Unverified** until local DB password is set in `backend/.env`) | `backend/alembic/versions/0001_stage1_initial.py` (15 tables + RLS policies) |
| PostgreSQL Row-Level Security (`FORCE RLS` + `campusline_app` `NOBYPASSRLS`) | **Implemented** (live PG test ready; **Skipped** until `TEST_DATABASE_URL` configured) | `backend/app/bootstrap_db.py`, `backend/tests/test_stage1_postgres_rls.py` |
| Domain-gated Student & Faculty/Mgmt registration | **Implemented & Tested** | Rejects personal emails; all exact prompt fields & validation |
| Single-use expiring email verification | **Implemented & Tested** | Account created **only after click**; encrypted pending payload; local mail outbox (no paid service needed) |
| Persistent auth, refresh rotation, logout revocation, password reset | **Implemented & Tested** | Argon2id + HS256 JWT + SHA-256 hashed rotating refresh tokens |
| Live ID check (camera-only, no gallery upload) | **Implemented & Tested** | AES-256-GCM encryption at rest; **conservative heuristics only** (never auto-approves; routes uncertain cases to Founder Queue) |
| Face-match ML / OCR / anti-spoofing neural models | **Unverified / Pending** | Optional ML plugins are **honestly marked `false`** in API responses — never fabricated |
| Founder Dashboard (ID review queue, audited viewer, reports, domains, user search, disable/restore, audit logs) | **Implemented & Tested (API)** | Frontend screens built in Expo Router |
| Account reporting + founder alert notifications | **Implemented & Tested** | Same-college guard enforced |
| Graduation background worker | **Implemented & Tested** (live PG test skips until DB env set) | `backend/app/worker.py --once` disables graduated students & revokes sessions |
| Expo app (iOS / Android / Web) | **Implemented & Typechecked** (`tsc --noEmit` passes; runtime device testing pending local DB `.env`) | Travel-inspired light/dark theme; **no fake buttons** |
| Clubs, Roles, Ticket Counter & Platform Screen | **Pending — Stage 2** | Not started yet |
| Events, Ferris Wheel, Filters & Bookmarks | **Pending — Stage 3** | Not started yet |
| Registration, Teams, Razorpay Payments, Waitlist & Versioned Sheets | **Pending — Stage 4** | Not started yet |
| Parachute Animation, Wallet, QR, Attendance & OD | **Pending — Stage 5** | Not started yet |
| Forums, Train Chat (WebSockets), DMs, Groups & Blocks | **Pending — Stage 6** | Not started yet |
| Profiles, Teammate Finder, Calendar & Push/Email Prefs | **Pending — Stage 7** | Not started yet |
| Fests, Sub-Events & Passes | **Pending — Stage 8** | Not started yet |
| Full Seed Showcase, Live Deploy & Demo Script | **Pending — Stage 9** | Not started yet |

---

## Architecture (Stage 1)

```text
Expo App (iOS / Android / Web)
   │  REST + Bearer JWT (SecureStore on mobile, localStorage on web)
   ▼
FastAPI Backend (Python 3.12 via uv)
   ├── api/auth.py          Domain gate, email verification, sessions, password reset
   ├── api/verification.py  Camera-only ID + selfie capture, encrypted upload, status
   ├── api/safety.py        College directory, account reports, notifications
   ├── api/founder.py       Domains, ID review queue, audited file stream, users, reports, audit
   ├── services/file_storage.py   AES-256-GCM encryption + mandatory id_file_access_logs
   ├── services/id_checker.py     Conservative quality & moiré heuristics (never auto-approves)
   ├── services/email_service.py  Local file outbox (dev) / SMTP (prod)
   └── worker.py            Graduation disabling job (polls or runs --once)
   │  SQLAlchemy 2 + transaction-local SET LOCAL RLS GUCs
   ▼
PostgreSQL (local PG 18.4 or Docker PG 16 / hosted PG in prod)
   - Migration role (owner): DATABASE_MIGRATION_URL
   - Runtime role (NOBYPASSRLS): DATABASE_URL (`campusline_app`)
```

### Plain-Language Module Guide
- `backend/app/core/config.py`: Reads all settings and secrets from environment variables.
- `backend/app/core/security.py`: Hashes passwords with Argon2id, signs JWT access tokens, and hashes opaque refresh/verification tokens with SHA-256.
- `backend/app/core/encryption.py`: Encrypts ID cards, selfies, and pending sign-up forms using **AES-256-GCM** with a unique random nonce per item and authenticated associated data (`college_id:user_id:purpose`).
- `backend/app/core/database.py`: Connects to PostgreSQL and binds `app.current_college_id`, `app.is_founder`, `app.current_user_id`, and `app.is_system` inside each transaction so **PostgreSQL RLS** enforces isolation even if an API query misses a filter.
- `backend/app/models/stage1.py`: Defines the 15 Stage 1 database tables with strict `CHECK` and `UNIQUE` constraints.
- `backend/alembic/versions/0001_stage1_initial.py`: Creates tables, indexes, and `ENABLE` + `FORCE ROW LEVEL SECURITY` policies (100% PG 16 & PG 18 compatible).
- `backend/app/bootstrap_db.py`: Creates the restricted `campusline_app` DB role with `NOBYPASSRLS`.
- `backend/app/services/id_checker.py`: Checks resolution, aspect ratio, Laplacian blur variance, specular glare ratio, and FFT screen-grid risk. **Never** auto-approves from scores alone.
- `backend/app/services/file_storage.py`: Stores encrypted `.enc` blobs on disk and **always** inserts an `id_file_access_logs` row whenever an ID card or selfie is decrypted.
- `backend/app/api/*`: FastAPI routers with server-side permission checks on every endpoint.
- `backend/app/worker.py`: Background worker that disables graduated students and revokes their active sessions.
- `app/app/*`: Expo Router screens (Welcome, Login, Register, Verify Email, Forgot/Reset Password, Camera-only Live ID Check, Verification Status, Home, Founder Dashboard).

---

## Local Setup (Zero Paid Services Required)

### 1. Create Environment Files
Copy `.env.example` to `backend/.env` and fill in your local PostgreSQL password, strong random keys, and founder passwords:

```powershell
Copy-Item .env.example backend\.env
Copy-Item app\.env.example app\.env
```

Generate fresh AES-256 & JWT keys:
```powershell
backend\.venv\Scripts\python.exe -c "import os, base64, secrets; print('JWT_SECRET=' + secrets.token_hex(32)); print('FILE_ENCRYPTION_KEY=' + base64.b64encode(os.urandom(32)).decode()); print('EMAIL_PAYLOAD_ENCRYPTION_KEY=' + base64.b64encode(os.urandom(32)).decode())"
```

### 2. Create Database, Run Migrations, Bootstrap RLS Role & Seed
Ensure PostgreSQL is running (local PG 18.4 on `127.0.0.1:5432`, or `docker compose up -d postgres` for PG 16), create an empty database named `campusline`, then run:

```powershell
cd backend
.venv\Scripts\alembic.exe upgrade head
.venv\Scripts\python.exe -m app.bootstrap_db
.venv\Scripts\python.exe -m app.seed
```

### 3. Run API, Worker & Expo App
```powershell
# Terminal 1 — FastAPI API
cd backend
.venv\Scripts\uvicorn.exe app.main:app --reload --host 0.0.0.0 --port 8000

# Terminal 2 — Background Worker (or add --once)
cd backend
.venv\Scripts\python.exe -m app.worker

# Terminal 3 — Expo App (Web / Android / iPhone)
cd app
npm start
```
> On physical Android/iPhone devices, set `EXPO_PUBLIC_API_URL=http://<YOUR_LAPTOP_LAN_IP>:8000/api/v1` in `app/.env` so the phone can reach your FastAPI server on the same Wi-Fi.

### 4. Inspect Verification / Reset Emails Locally
With `EMAIL_BACKEND=local_file` (default), outgoing emails are saved as JSON files inside `backend/storage/mail_outbox/`. Open the newest `.json` file to copy the verification token or link.

---

## Demo Accounts (Seeded by `python -m app.seed`)
- **Founders** (emails & passwords strictly from `backend/.env`): `FOUNDER_NEEL_*`, `FOUNDER_SRUTHI_*`, `FOUNDER_ADMIN_*`
- **Sample Student (SNU Chennai):** `arjun.iot@snuchennai.edu.in` (demo password set in `app/seed.py`: `DemoPass#2026` — dev sample only)
- **Sample Faculty (SNU Chennai):** `kavya.fac@snuchennai.edu.in` (`DemoPass#2026`)
- **Sample Student (Second College — isolation demo):** `rohan@demoit.edu.in` (`DemoPass#2026`)

---

## Running Tests
```powershell
cd backend
# Unit + end-to-end API flow tests (no live PG credentials needed)
.venv\Scripts\pytest.exe -v

# Live PostgreSQL + RLS tests (requires migrated DB & campusline_app role)
$env:TEST_DATABASE_MIGRATION_URL="postgresql+psycopg://postgres:<PW>@127.0.0.1:5432/campusline"
$env:TEST_DATABASE_URL="postgresql+psycopg://campusline_app:<APP_PW>@127.0.0.1:5432/campusline"
.venv\Scripts\pytest.exe -v tests\test_stage1_postgres_rls.py
```

---

## Known Limits (Stage 1)
1. **No neural face-match / OCR / AI-gen model loaded yet** — `id_checker.py` runs deterministic resolution, crop, blur, glare, and FFT moiré heuristics only. All uncertain cases route to the Founder Review Queue.
2. **Local encrypted file storage** — Stage 1 stores encrypted `.enc` blobs on local disk (`backend/storage/encrypted_files`). Production should swap the blob store adapter to private S3/GCS-compatible object storage while keeping AES-256-GCM envelope encryption.
3. **Browser camera note on web** — camera capture works best on HTTPS/localhost or real iOS/Android phones via Expo Go.
4. **Live PostgreSQL integration & RLS tests** are ready in `tests/test_stage1_postgres_rls.py` and skip automatically until you configure `TEST_DATABASE_URL` and `TEST_DATABASE_MIGRATION_URL`.

## Open-Source Credits & AI Tool Disclosure
- **Open-source stack:** FastAPI, SQLAlchemy 2, Alembic, psycopg, Pydantic v2, PyJWT, argon2-cffi, cryptography, Pillow, NumPy, pytest, ruff, Expo, React Native, Expo Router, Expo Camera, Expo Secure Store, PostgreSQL.
- **AI coding tools disclosure:** This repository is being built with AI coding assistance (Google Antigravity) under the team's architectural review, testing, and manual verification.
