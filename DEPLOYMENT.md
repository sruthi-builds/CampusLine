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
- `FILE_ENCRYPTION_KEY` (base64-encoded 32 bytes for AES-256-GCM)
- `EMAIL_PAYLOAD_ENCRYPTION_KEY` (base64-encoded 32 bytes)
- `CORS_ORIGINS` (comma-separated allowed web origins)
- `PUBLIC_APP_URL` (https URL of the deployed web app)
- `EMAIL_BACKEND=smtp` + SMTP credentials (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `EMAIL_FROM`)
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (test mode keys for hackathon demo)
- `FOUNDER_*` bootstrap email/password env vars (never allow public founder registration)

### Startup Sequence
```bash
docker compose up --build -d
# Or manually on cloud container:
alembic upgrade head
python -m app.bootstrap_db
python -m app.seed   # Skips demo users automatically in production/staging
uvicorn app.main:app --host 0.0.0.0 --port 8000
```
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

## 5. Verification Before Going Live
- Confirm `campusline_app` has `rolsuper = false` and `rolbypassrls = false`.
- Configure Razorpay webhook URL to `https://api.your-domain.example/api/v1/payments/webhook`.
- Verify `/healthz` and `/readyz` return `200 OK`.
