# CampusLine Deployment & Android APK Build Guide

## 1. Backend Deployment (Docker / Cloud VM / Render / Railway / Fly.io)
The backend ships with [backend/Dockerfile](backend/Dockerfile) and [docker-compose.yml](docker-compose.yml).

### Required Production Environment Variables
Set these in your host's secret manager (never commit `.env` files):
- `APP_ENV=production`
- `DATABASE_MIGRATION_URL` (PostgreSQL owner/migration role)
- `DATABASE_URL` (restricted `campusline_app` role with `NOBYPASSRLS`)
- `APP_DB_ROLE_PASSWORD`
- `JWT_SECRET` (minimum 32 random bytes, hex)
- `QR_SIGNING_SECRET` (minimum 32 random bytes; required in `APP_ENV=production`)
- `FILE_ENCRYPTION_KEY` (base64-encoded 32 bytes for AES-256-GCM; required in `APP_ENV=production`)
- `EMAIL_PAYLOAD_ENCRYPTION_KEY` (base64-encoded 32 bytes; required in `APP_ENV=production`)
- `STORAGE_BACKEND` (`local` or `s3`), plus `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT_URL`, and `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` (or standard `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`) when using `s3`. For **Backblaze B2**, always use a **private bucket** with a bucket-scoped read/write application key and endpoint `https://s3.<region>.backblazeb2.com` (`boto3` is locked in `backend/uv.lock` and uses path-style addressing + `when_required` checksums). Existing `.enc` files keep their bare `storage_key` filenames and AES-256-GCM encryption unchanged — zero DB migration is required.
- `REDIS_URL` (optional; recommended for distributed rate limiting / multi-replica deployments)
- `AUTH_RATE_LIMIT_PER_MIN` (sliding-window per-IP limit for auth endpoints; default configured in `config.py`)
- `EXPO_PUSH_ACCESS_TOKEN` (optional; used by `push_service.py` for Expo Push API delivery)
- `CORS_ORIGINS` (comma-separated allowed web origins)
- `PUBLIC_APP_URL` (https URL of the deployed web app)
- `EMAIL_BACKEND=smtp` + SMTP credentials (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `EMAIL_FROM`)
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (test mode keys for hackathon demo)
- `FOUNDER_*` bootstrap email/password env vars (never allow public founder registration)

### Startup Sequence
Normal API startup intentionally does **not** run migrations or `python -m app.seed`.
Always run schema migrations and role bootstrap explicitly, and keep `--workers 1` while WebSocket hubs (`SyncHub` and `_RoomHub`) are in-process (add Redis pub/sub before scaling to multiple API workers or replicas):

```bash
# 1. Fresh empty PostgreSQL 18 database
docker compose up -d postgres
docker compose run --rm --no-deps api alembic upgrade head
docker compose run --rm --no-deps api python -m app.bootstrap_db
docker compose up -d --build api worker

# 2. Restored database dump
# Restore dump into $POSTGRES_DB first, then:
docker compose run --rm --no-deps api python -m app.bootstrap_db
docker compose run --rm --no-deps api alembic upgrade head
docker compose up -d --build api worker

# Or manually on a cloud container (single API worker):
alembic upgrade head
python -m app.bootstrap_db
uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 1
```
*(Run `python -m app.seed` only manually on a brand-new disposable dev database — never against an existing or restored database.)*

Dependencies are locked in `backend/uv.lock` and installed reproducibly via `uv sync --frozen --no-dev`.
Local Docker Compose uses `postgres:18-alpine` with a dedicated `pgdata18` volume (`PGDATA=/var/lib/postgresql/data`) and mounts `./backend/storage/encrypted_files:/app/storage/encrypted_files` and `./backend/storage/mail_outbox:/app/storage/mail_outbox`.
Run the background worker as a second process/service:
```bash
python -m app.worker
```
It runs:
1. Graduation account disabling + club role revocation.
2. Expired `pending_payment` and `waitlist_offered` seat releases + next-waitlist promotion.
3. 24-hour upcoming event reminders (respecting `notification_preferences`, deduplicated per registration).

## 2. Web App Deployment
```bash
cd app
export EXPO_PUBLIC_API_URL=https://api.your-domain.example/api/v1
npx expo export --platform web --output-dir dist
```
Host `app/dist/` on any static host (Cloudflare Pages, Vercel, Netlify, Firebase Hosting) with SPA fallback rewriting unknown paths to `index.html`.

## 3. Android APK Build (EAS)
Configured via [app/eas.json](app/eas.json).
```bash
cd app
npm install -g eas-cli
eas login
# Set EXPO_PUBLIC_API_URL in EAS secrets or eas.json env before building:
eas build --platform android --profile preview
```
The `preview` profile produces a directly installable `.apk` for Android phones. Use `--profile production` for Play Store `.aab` bundles.

## 4. iOS Build (EAS / Xcode)
```bash
cd app
eas build --platform ios --profile preview
```
Requires an Apple Developer account for device provisioning / TestFlight distribution. For immediate hackathon testing without signing, run `npx expo start` and open in Expo Go on iPhone over the same Wi-Fi with `EXPO_PUBLIC_API_URL=http://<LAN_IP>:8000/api/v1`.

## 5. Platform Notes & Pending Approvals
- **Database Migration `0008_platform_completeness`:** Adds event metadata (`poster_file_id`, `tags_json`, `external_reg_url`, `reg_open_at`, `reg_close_at`), profile `internships_json`, teammate `max_team_size`, fest `max_sub_events_per_club`, paid fest pass tracking columns on `fest_pass_purchases`, and FORCE-RLS tables (`attendance_rejections`, `fest_coordinators`, `chat_read_cursors`, `push_tokens`). Verified via isolated PostgreSQL 18.4 (`0001→0008→0007→0008` + full `75/75` pytest). **Apply to the local development `campusline` database only after explicit approval.**
- **Payments (Expo Go vs EAS Dev Build):** `react-native-razorpay` (with GPay/PhonePe/Paytm UPI intent) requires a native EAS development build or standalone APK; `RazorpayCheckout.tsx` loads it dynamically so Expo Go never crashes and falls back to hosted Razorpay Payment Links (`POST /payments/link`) or Razorpay `checkout.js` on web. Without `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET`, local dev uses honest mock order/refund IDs and never simulates payment success.
- **Push Notifications:** Registering remote Expo Push Tokens requires an EAS `projectId` and a physical Android/iOS build (gracefully skipped in Expo Go and web).
- **ID Verification Checks:** Server-side `id_checker.py` currently performs deterministic blur/glare/moiré heuristics only; automated OCR, face matching, and liveness anti-spoofing require integrating an external verification provider or self-hosted ML pipeline.

## 6. Verification Before Going Live
- Confirm `campusline_app` has `rolsuper = false` and `rolbypassrls = false`.
- Configure Razorpay webhook URL to `https://api.your-domain.example/api/v1/payments/webhook`.
- Verify `/healthz` and `/readyz` return `200 OK`.
