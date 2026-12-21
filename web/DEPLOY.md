# MailMind Deployment Guide (PC/Mobile/Tablet Browser + Android)

This project (`MailMind-web`) serves:
- **PC / Laptop browser** (responsive dashboard + PWA install)
- **Phone / Tablet browser** (responsive mobile bottom nav + PWA install)
- **Shared REST API** that your Android app (`c:\$websites\MailMind`) can sync with using Google ID tokens (`Authorization: Bearer <idToken>`).

---

## Step 1: Push `MailMind-web` to GitHub (or use Vercel CLI)
```powershell
cd "c:\$websites\MailMind-web"
git init
git add .
git commit -m "Initial MailMind web and API"
```
Push to a GitHub repository (private or public — `.env.local` is already git-ignored).

## Step 2: Create the Vercel Project & Provision Neon Postgres
1. Install Vercel CLI (optional): `npm i -g vercel`
2. Go to https://vercel.com/new and import your `MailMind-web` repo (or run `vercel` inside `c:\$websites\MailMind-web`).
3. Provision **Neon Postgres** from the **Vercel Marketplace** (Storage tab → **Create Database → Neon**), or via CLI:
   ```powershell
   vercel integration add neon
   ```
   This automatically creates `DATABASE_URL` in your Vercel project.
4. Open the **Neon SQL Editor** in your dashboard and run the entire contents of `schema.sql` once.

## Step 3: Update Your Google Cloud OAuth Web Client
In **Google Cloud Console → Google Auth Platform → Clients**, open your **Web application** client (`164201656188-co3381i4vm97l4tmgp20hqa0f7namkgk.apps.googleusercontent.com`):
1. Under **Authorized JavaScript origins**, add:
   - `http://localhost:3000`
   - `https://YOUR-VERCEL-DOMAIN.vercel.app`
2. Under **Authorized redirect URIs**, add:
   - `http://localhost:3000/api/auth/callback/google`
   - `https://YOUR-VERCEL-DOMAIN.vercel.app/api/auth/callback/google`
3. Copy the **Client Secret** *(keep it strictly in Vercel Environment Variables — never commit it or put it in Android)*.

## Step 4: Set Vercel Environment Variables
In **Vercel Dashboard → Project → Settings → Environment Variables**, add these for **Production** (and Preview/Development if needed):

| Variable | Type | Value |
|---|---|---|
| `DATABASE_URL` | Secret | Auto-set by Neon integration |
| `GOOGLE_CLIENT_ID` | Config | `164201656188-co3381i4vm97l4tmgp20hqa0f7namkgk.apps.googleusercontent.com` |
| `GOOGLE_CLIENT_SECRET` | Secret | Copied from Google Cloud Web Client |
| `SESSION_SECRET` | Secret | Output of `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `TOKEN_ENCRYPTION_KEY` | Secret | Second random 64-hex string (different from `SESSION_SECRET`) |
| `NEXT_PUBLIC_APP_URL` | Config | `https://YOUR-VERCEL-DOMAIN.vercel.app` *(no trailing slash)* |

Redeploy (`vercel --prod` or **Deployments → Redeploy**) after saving env vars.

Verify readiness at: `https://YOUR-VERCEL-DOMAIN.vercel.app/api/health`

## Step 5: Move Google OAuth from Testing to Production (Optional Public Launch)
1. In **Google Cloud Console → Google Auth Platform → Branding**, set:
   - **App homepage:** `https://YOUR-VERCEL-DOMAIN.vercel.app`
   - **Privacy Policy:** `https://YOUR-VERCEL-DOMAIN.vercel.app/privacy`
   - **Terms of Service:** `https://YOUR-VERCEL-DOMAIN.vercel.app/terms`
2. Under **Audience**, click **Publish App**.
3. Because `https://www.googleapis.com/auth/gmail.readonly` is a **restricted scope**, public access beyond 100 unverified users requires Google OAuth verification (demo video + Limited Use check) and typically an annual **CASA Tier 2** security assessment.

## Step 6: Install on Mobile, Tablet & PC
- **PC / Laptop browser:** open `https://YOUR-VERCEL-DOMAIN.vercel.app` and click **Install** in Chrome/Edge address bar (PWA).
- **Phone / Tablet browser:** open the same URL and tap **Add to Home screen / Install app**.
- **Native Android APK (`c:\$websites\MailMind`):** build signed `.aab` with `.\gradlew.bat bundleRelease`, add the release SHA-1 (and Play App Signing SHA-1) to your **Android** OAuth client in Google Cloud, and point your Android sync client at `https://YOUR-VERCEL-DOMAIN.vercel.app/api/*` passing `Authorization: Bearer <Google ID token>`.

## Vercel Custom Metrics Emitted
- `mailmind.auth.callback` (`outcome`)
- `mailmind.sync.runs` (`outcome`), `mailmind.sync.duration_ms`
- `mailmind.reminders.created` (`outcome`, `sourceType`), `mailmind.reminders.completed` (`outcome`), `mailmind.reminders.removed` (`sourceType`)
- `mailmind.alerts.triggered` (`outcome`)
