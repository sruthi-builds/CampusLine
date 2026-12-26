# CampusLine — macOS & Physical iPhone Development Guide

This guide sets up an **independent local development environment** on macOS (local PostgreSQL, local FastAPI backend, locally generated secrets, and an **Expo SDK 52 iOS development build** installed via Xcode onto a physical iPhone).

> **Security rule:** Never share `.env` files, database passwords, JWT secrets, encryption keys, or email credentials over chat or Git. Generate your own local secrets on your Mac.

---

## 1. Prerequisites for macOS

Install the following tools (via [Homebrew](https://brew.sh/) where applicable):

- **Xcode** (latest compatible with your macOS) + Xcode Command Line Tools:
  ```bash
  xcode-select --install
  ```
- **CocoaPods** (required to install native iOS pods):
  ```bash
  brew install cocoapods
  ```
- **Node.js (LTS 20+)** and **npm**:
  ```bash
  brew install node@20
  node --version
  npm --version
  ```
- **Git** (configured with **your own genuine** author identity):
  ```bash
  git config --global user.name "Your Full Name"
  git config --global user.email "your-github-email-or-noreply@users.noreply.github.com"
  ```
- **Python 3.12** and **`uv`**:
  ```bash
  brew install uv
  uv python install 3.12
  ```
- **PostgreSQL 16**:
  ```bash
  brew install postgresql@16
  brew services start postgresql@16
  ```
  Ensure `psql` is on your `PATH` (Apple Silicon default):
  ```bash
  echo 'export PATH="/opt/homebrew/opt/postgresql@16/bin:$PATH"' >> ~/.zshrc
  source ~/.zshrc
  ```
- **Watchman** *(optional, improves Metro file watching)*:
  ```bash
  brew install watchman
  ```

---

## 2. Clone the Repository & Checkout Branch

```bash
git clone https://github.com/sruthi-builds/CampusLine.git
cd CampusLine
git checkout main
```

Once Phase 0 is merged into `main`, switch to your assigned feature branch:

```bash
git checkout -b feature/faculty-management   # or git checkout feature/faculty-management if already created
```

*(Never commit directly to `main`, and never push without review.)*

---

## 3. Create Local PostgreSQL Database

Create your own **local-only** `campusline` database:

```bash
createdb campusline
psql -d campusline -c "SELECT version();"
```

Set a strong **alphanumeric** local password for your PostgreSQL admin user (`postgres` or your local superuser) if needed, so URL parsing never breaks on special characters like `@` or `:`:

```bash
psql -d postgres -c "ALTER USER postgres WITH PASSWORD 'YOUR_LOCAL_ALPHANUMERIC_PASSWORD';"
```

*(If Homebrew PostgreSQL created your macOS username as the superuser instead of `postgres`, either create a `postgres` superuser role with `createuser -s postgres` or use your macOS username in `DATABASE_MIGRATION_URL`.)*

---

## 4. Configure Local Backend Environment (`backend/.env`)

Copy the template from the repo root into `backend/.env` (this file is gitignored):

```bash
cp .env.example backend/.env
```

Generate fresh local-only secrets (copy each output into `backend/.env`—never commit them):

```bash
# JWT_SECRET (hex, >= 32 bytes)
openssl rand -hex 32

# FILE_ENCRYPTION_KEY (run once, paste output)
python3 -c "import os, base64; print(base64.b64encode(os.urandom(32)).decode())"

# EMAIL_PAYLOAD_ENCRYPTION_KEY (run again for a DIFFERENT key)
python3 -c "import os, base64; print(base64.b64encode(os.urandom(32)).decode())"

# Local alphanumeric password for campusline_app runtime role
openssl rand -hex 12
```

Required variables to update in `backend/.env`:

- `DATABASE_MIGRATION_URL=postgresql+psycopg://postgres:<ADMIN_PASS>@127.0.0.1:5432/campusline`
- `DATABASE_URL=postgresql+psycopg://campusline_app:<APP_ROLE_PASS>@127.0.0.1:5432/campusline`
- `APP_DB_ROLE_PASSWORD=<APP_ROLE_PASS>` *(must exactly match the password in `DATABASE_URL`)*
- `JWT_SECRET=<GENERATED_HEX>`
- `FILE_ENCRYPTION_KEY=<GENERATED_BASE64_KEY_1>`
- `EMAIL_PAYLOAD_ENCRYPTION_KEY=<GENERATED_BASE64_KEY_2>`
- `EMAIL_BACKEND=local_file` *(writes verification/reset emails to `backend/storage/mail_outbox/` — no SMTP needed locally)*
- `FOUNDER_NEEL_PASSWORD`, `FOUNDER_SRUTHI_PASSWORD` *(set strong local dev passwords; leave `FOUNDER_ADMIN_PASSWORD` blank or set a password — blank safely skips the third founder account)*

Verify `backend/.env` is ignored by Git:

```bash
git check-ignore -v backend/.env
```

---

## 5. Set Up Python 3.12 Backend, Migrations & Seed (Local DB Only)

> **Double-check:** Confirm `DATABASE_MIGRATION_URL` points to `127.0.0.1:5432/campusline` on your Mac before running migrations.

```bash
cd backend
uv venv --python 3.12
uv pip install -e ".[dev]"

# 1. Apply migrations
.venv/bin/python -m alembic upgrade head

# 2. Create restricted runtime role (campusline_app, NOBYPASSRLS)
.venv/bin/python -m app.bootstrap_db

# 3. Seed colleges, founders, and local demo users (idempotent)
.venv/bin/python -m app.seed
```

Verify the backend test suite passes locally:

```bash
.venv/bin/pytest -v tests
```

---

## 6. Run FastAPI on All Interfaces

Physical iPhones **cannot** reach `127.0.0.1` on your Mac. Bind FastAPI to `0.0.0.0`:

```bash
cd backend
.venv/bin/python -m uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

If macOS asks whether to allow incoming network connections for Python, click **Allow**.

---

## 7. Find Your Mac LAN IP & Configure Frontend (`app/.env`)

Find your Mac's Wi-Fi IPv4 address:

```bash
ipconfig getifaddr en0
```

*(If your Mac uses a different interface such as `en1`, check System Settings → Network → Wi-Fi → Details.)*

Create `app/.env` from `app/.env.example` (also gitignored):

```bash
cd ../app
cp .env.example .env
```

Edit `app/.env`:

```dotenv
EXPO_PUBLIC_API_URL=http://<YOUR_MAC_LAN_IP>:8000/api/v1
```

On your **iPhone**, open **Safari** and verify:

```
http://<YOUR_MAC_LAN_IP>:8000/readyz
```

Expected response: `{"status":"ready","database":"connected"}`.

---

## 8. Install Frontend Dependencies & Check TypeScript

```bash
cd app
npm install
npm run typecheck
```

Do **not** upgrade Expo SDK 52, React (`18.3.1`), React Native (`0.76.9`), or `query-string` (`7.1.3`) on a feature branch.

---

## 9. Build & Run on a Physical iPhone (Expo SDK 52 Dev Build)

> **Why not App Store Expo Go?** The public App Store version of Expo Go only supports the latest Expo SDK release(s), not SDK 52. Use an Xcode **development build** so your iPhone runs the exact SDK 52 native runtime (and supports `campusline://` deep links and future native modules like push notifications).

1. **Install `expo-dev-client` (only when ready to build the dev client):**
   ```bash
   cd app
   npx expo install expo-dev-client
   ```
   *(If `package.json` / `package-lock.json` changes, coordinate with your teammate so both Windows/Android and Mac/iOS stay in sync via a single reviewed commit.)*

2. **Prepare your iPhone:**
   - Connect your iPhone to the Mac with a USB cable.
   - Tap **Trust This Computer** on the iPhone.
   - Enable **Developer Mode**: *Settings → Privacy & Security → Developer Mode → On* (requires restart).

3. **Generate the native iOS project (runs CocoaPods automatically):**
   ```bash
   npx expo prebuild --platform ios
   ```
   *(Note: generated `ios/` should remain gitignored unless the team explicitly chooses bare workflow.)*

4. **Configure Signing in Xcode:**
   ```bash
   open ios/CampusLine.xcworkspace
   ```
   - Select the **CampusLine** project in the left navigator → **Signing & Capabilities**.
   - Enable **Automatically manage signing**.
   - Select your **Team** (a free Personal Team Apple ID works for 7-day device installs).
   - Confirm Bundle Identifier is `edu.campusline.app` (if your Personal Team reports a uniqueness collision, temporarily append your initials in Xcode locally without committing the change).

5. **Build & install onto your physical iPhone:**
   - Either click **Run (▶)** in Xcode with your physical iPhone selected, **or** run:
     ```bash
     npx expo run:ios --device
     ```
   - If iOS warns *"Untrusted Developer"*, go to *Settings → General → VPN & Device Management → Developer App* and trust your Apple ID.

6. **Start Metro with `--dev-client`:**
   ```bash
   npx expo start --dev-client --lan -c
   ```
   - Open **CampusLine** on your iPhone, connect to the displayed LAN Metro URL, and tap **Allow** on the iOS **Local Network** permission prompt.

---

## 10. Troubleshooting

### Network / `Network request failed`
- **Wrong URL:** Never use `localhost` or `127.0.0.1` in `app/.env` on a physical iPhone; always use `ipconfig getifaddr en0`.
- **iOS Local Network Permission denied:** Check *Settings → Privacy & Security → Local Network* and enable **CampusLine**.
- **Campus Wi-Fi AP Isolation:** Many college Wi-Fi networks block device-to-device traffic on the same SSID. Switch both your Mac and iPhone to a **phone hotspot** or home Wi-Fi if Safari cannot load `/readyz`.
- **DHCP IP changed:** Re-run `ipconfig getifaddr en0`, update `app/.env`, and restart Metro with `npx expo start --dev-client --lan -c`.
- **macOS Firewall:** Check *System Settings → Network → Firewall → Options* and allow incoming connections for Python.
- **ATS / HTTP:** `app/app.json` configures `NSAppTransportSecurity.NSAllowsLocalNetworking: true`, which allows plain HTTP to private LAN IPv4 addresses while keeping HTTPS enforced for public hosts.

### Camera / ID Verification
- Verify **Camera** permission is allowed in *Settings → CampusLine → Camera*.
- CampusLine uses still-photo capture only (`microphonePermission: false`, `recordAudioAndroid: false`), so no microphone prompt should appear.
- If the front/back camera preview appears blank after switching steps, check Metro logs for `CameraView` mount errors and confirm you are testing on a physical iPhone (iOS Simulator has no real camera).
- `expo-camera` encodes JPEG on iOS/Android by default (and web uses `imageType: 'jpg'`). HEIC/HEIF uploads are **not** supported by the backend (`ALLOWED_IMAGE_TYPES` is JPEG/PNG/WebP only), so the app explicitly rejects `.heic`/`.heif` URIs with a clear message before upload.

### Signing / CocoaPods / Build Errors
- **7-day free certificate expired:** Rebuild from Xcode (`Run ▶`) after 7 days.
- **CocoaPods out of date / pod install failed:**
  ```bash
  cd ios
  pod repo update
  pod install
  cd ..
  ```
- **Stale Metro cache after pulling changes:**
  ```bash
  npx expo start --dev-client --lan -c
  ```
- **Missing module error:** Delete nothing blindly—run `npm install` first and verify `query-string@7.1.3` is installed.
