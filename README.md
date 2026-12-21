# MailMind

Multi-account mail & SMS deadline reminder app (**Extract → Prioritize → Notify**) with morning 6:30 AM reminders, WhatsApp-style heads-up alerts, completion follow-up checks, and a **Work Done** chart (Day / Month / Year).

## Repository Layout

- **Repository root (`/`)** — Native **Android (Java, XML, Material 3, Room, Natty, AlarmManager)** app for phones, tablets, and Chromebooks.
  - Configure `GOOGLE_WEB_CLIENT_ID` in `local.properties` (git-ignored) and build with Android Studio or `.\gradlew.bat assembleDebug` / `bundleRelease`.
- **[`web/`](web/)** — Responsive **Next.js 16 + Neon Postgres** web app, installable PWA, and shared REST API for **PC, tablet, and mobile browsers** (plus Android sync).
  - When importing this repo into **Vercel**, set **Root Directory** to `web`.
  - Full deployment instructions: [`web/DEPLOY.md`](web/DEPLOY.md).

## Security & Privacy

- Secrets (`local.properties`, `keystore.properties`, `*.jks`, `.env.local`) are excluded via `.gitignore`.
- Gmail scope is strictly read-only (`https://www.googleapis.com/auth/gmail.readonly`).
- Full email bodies, full SMS messages, and OTP codes are never stored or logged.
