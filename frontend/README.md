# CampusLine Frontend

Standalone Expo SDK 58 frontend for CampusLine.

## Backend
The app is configured to use the CampusLine Backend V1 API:
`https://campusline-api.onrender.com/api/v1`

## Setup
```bash
cp .env.example .env
npm install
npm run web
```

For a web export:
```bash
EXPO_PUBLIC_API_URL=https://campusline-api.onrender.com/api/v1 npx expo export --platform web
```

Type-check:
```bash
npm run typecheck
```

Native iOS and Android projects and the 3D source assets are included. Do not commit local `.env` files, dependency folders, build output, or signing credentials.
