"""One-time local OAuth 2.0 helper to obtain a Gmail API refresh token for EMAIL_BACKEND=gmail_api.

Usage (PowerShell):
    $env:GMAIL_CLIENT_ID = "<your-client-id>"
    $env:GMAIL_CLIENT_SECRET = "<your-client-secret>"
    C:\\dev\\CampusLine\\backend\\.venv\\Scripts\\python.exe C:\\dev\\CampusLine\\backend\\scripts\\gmail_oauth_setup.py

Security:
- Reads GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET exclusively from environment variables.
- Never writes secrets or tokens to any file in the repository.
- Never prints access_token or client_secret.
"""

from __future__ import annotations

import http.server
import json
import os
import secrets
import urllib.parse
import urllib.request
import webbrowser

REDIRECT_URI = "http://localhost:8085/oauth2callback"
AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
SCOPE = "https://www.googleapis.com/auth/gmail.send"


def main() -> None:
    client_id = os.environ.get("GMAIL_CLIENT_ID", "").strip()
    client_secret = os.environ.get("GMAIL_CLIENT_SECRET", "").strip()
    if not client_id or not client_secret:
        raise SystemExit(
            "ABORT: Set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET in your environment before running."
        )

    expected_state = secrets.token_urlsafe(24)
    auth_params = urllib.parse.urlencode(
        {
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "response_type": "code",
            "scope": SCOPE,
            "access_type": "offline",
            "prompt": "consent",
            "include_granted_scopes": "true",
            "state": expected_state,
        }
    )
    consent_url = f"{AUTH_URL}?{auth_params}"

    result: dict[str, str | None] = {"code": None, "error": None}

    class CallbackHandler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            parsed = urllib.parse.urlsplit(self.path)
            if parsed.path != "/oauth2callback":
                self.send_response(404)
                self.end_headers()
                return
            qs = urllib.parse.parse_qs(parsed.query)
            state = (qs.get("state") or [""])[0]
            if not secrets.compare_digest(state, expected_state):
                result["error"] = "OAuth state mismatch."
                self.send_response(400)
                self.end_headers()
                self.wfile.write(b"OAuth state mismatch. You may close this window.")
                return
            if "error" in qs:
                result["error"] = qs["error"][0]
                self.send_response(400)
                self.end_headers()
                self.wfile.write(b"Authorization declined or failed. You may close this window.")
                return
            result["code"] = (qs.get("code") or [""])[0]
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(
                b"<html><body><h2>CampusLine Gmail OAuth Complete</h2>"
                b"<p>Return to your terminal window. You may close this tab.</p></body></html>"
            )

        def log_message(self, format: str, *args: object) -> None:
            return  # Suppress HTTP access logs containing query params

    server = http.server.HTTPServer(("127.0.0.1", 8085), CallbackHandler)
    print("Opening Google OAuth consent screen in your browser...")
    print("Sign in ONLY with the intended sender account (campusline06@gmail.com).")
    webbrowser.open(consent_url)

    while result["code"] is None and result["error"] is None:
        server.handle_request()
    server.server_close()

    if result["error"] or not result["code"]:
        raise SystemExit(f"ABORT: OAuth failed ({result['error'] or 'missing code'}).")

    token_body = urllib.parse.urlencode(
        {
            "code": result["code"],
            "client_id": client_id,
            "client_secret": client_secret,
            "redirect_uri": REDIRECT_URI,
            "grant_type": "authorization_code",
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        TOKEN_URL,
        data=token_body,
        method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        tokens = json.loads(resp.read().decode("utf-8"))

    refresh_token = tokens.get("refresh_token")
    if not refresh_token:
        raise SystemExit(
            "ABORT: No refresh_token returned. Revoke prior app access at myaccount.google.com/permissions and retry."
        )

    print("\n[SUCCESS] Gmail API refresh_token obtained.")
    print("Copy this GMAIL_REFRESH_TOKEN directly into Render -> campusline-api -> Environment:")
    print(refresh_token)
    print("\nRequired Render Environment Variables:")
    print("  EMAIL_BACKEND=gmail_api")
    print("  EMAIL_FROM=campusline06@gmail.com")
    print("  GMAIL_CLIENT_ID=<your-client-id>")
    print("  GMAIL_CLIENT_SECRET=<your-client-secret>")
    print("  GMAIL_REFRESH_TOKEN=<above-token>")
    print("  PUBLIC_APP_URL=https://campusline-frontend.vercel.app")


if __name__ == "__main__":
    main()
