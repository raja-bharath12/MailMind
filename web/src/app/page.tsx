import { getServerSessionUser } from "@/lib/auth";
import MailMindClient from "@/components/MailMindClient";

export const dynamic = "force-dynamic";

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  server_config:
    "Google OAuth environment variables are not set on Vercel yet. Add GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, SESSION_SECRET, TOKEN_ENCRYPTION_KEY, and DATABASE_URL in Vercel, then redeploy.",
  invalid_state: "Your sign-in session expired. Please click Sign in with Google again.",
  token_exchange: "Google could not finish sign-in. Double-check your redirect URI and Client Secret in Google Cloud and Vercel.",
  no_access_token: "Google did not return an access token. Please try signing in again.",
  userinfo_failed: "Unable to read your Google profile. Please try again.",
  missing_profile: "Google profile did not include an email address.",
  callback_error: "Something went wrong during sign-in. Please verify your database schema and try again."
};

export default async function HomePage({
  searchParams
}: {
  searchParams: Promise<{ authError?: string }>;
}) {
  const user = await getServerSessionUser();
  if (user) {
    return <MailMindClient user={user} />;
  }

  const params = await searchParams;
  const authErrorMessage = params.authError
    ? AUTH_ERROR_MESSAGES[params.authError] ?? "Unable to sign in right now. Please try again."
    : null;

  return (
    <main className="landing">
      <div className="landing-grid-bg" aria-hidden="true" />
      <div className="landing-glow landing-glow-a" aria-hidden="true" />
      <div className="landing-glow landing-glow-b" aria-hidden="true" />

      <div className="landing-shell">
        <div className="landing-columns">
          {/* Left editorial hero */}
          <section className="hero-col">
            <div className="hero-pill">
              <span className="hero-pill-dot" />
              Extract &middot; Prioritize &middot; Notify
            </div>

            <h1 className="landing-title">
              Turn mail and messages into{" "}
              <span className="title-accent">deadlines you never miss.</span>
            </h1>

            <p className="landing-lead">
              MailMind scans recent emails with read-only access, pulls out assessments,
              interviews, fees, and due dates, schedules <strong>6:30&nbsp;AM morning reminders</strong>{" "}
              with follow-up completion checks, and tracks your <strong>Work Done</strong> across every device.
            </p>

            <div className="feature-strip">
              <div className="feature-card">
                <div className="feature-icon amber">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm6-6v-5c0-3.07-1.63-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.64 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z" />
                  </svg>
                </div>
                <h3>6:30 AM checks</h3>
                <p>Daily morning heads-up plus &ldquo;Did you complete it?&rdquo; follow-ups.</p>
              </div>

              <div className="feature-card">
                <div className="feature-icon green">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M5 9.2h3V19H5V9.2zM10.6 5h2.8v14h-2.8V5zm5.6 8H19v6h-2.8v-6z" />
                  </svg>
                </div>
                <h3>Work Done chart</h3>
                <p>Filter completion progress by Day, Month, or Year in one slide drawer.</p>
              </div>

              <div className="feature-card">
                <div className="feature-icon indigo">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm0 10.99h7c-.53 4.12-3.28 7.79-7 8.94V12H5V6.3l7-3.11v8.8z" />
                  </svg>
                </div>
                <h3>Private by design</h3>
                <p>Read-only Gmail. Never stores full email bodies, SMS text, or OTPs.</p>
              </div>
            </div>
          </section>

          {/* Right sign-in card + live mini preview */}
          <section className="auth-col">
            <div className="auth-card">
              <div className="auth-card-eyebrow">
                <svg width="32" height="32" viewBox="0 0 48 48" aria-hidden="true">
                  <rect x="4" y="4" width="40" height="40" rx="11" fill="#3B5BDB" />
                  <rect x="10" y="16" width="28" height="17" rx="3" fill="#FFFFFF" />
                  <path d="M12 19l12 8 12-8" fill="none" stroke="#3B5BDB" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                  <circle cx="36" cy="15" r="5" fill="#F59E0B" />
                </svg>
                <div>
                  <div className="auth-brand-name">MailMind</div>
                  <div className="auth-brand-sub">PC &middot; Tablet &middot; Mobile</div>
                </div>
              </div>

              <h2 className="auth-heading">Welcome back</h2>
              <p className="auth-copy">
                Connect your Google account to sync deadlines and keep your reminders unified across browser and Android.
              </p>

              {authErrorMessage && (
                <div className="auth-error-box" role="alert">
                  <strong>Sign-in not ready yet</strong>
                  <p>{authErrorMessage}</p>
                </div>
              )}

              <a className="google-oauth-btn" href="/api/auth/google">
                <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="#4285F4" d="M21.8 12.2c0-.7-.1-1.4-.2-2H12v3.9h5.5c-.2 1.2-1 2.3-2 3v2.5h3.2c1.9-1.7 3.1-4.3 3.1-7.4z" />
                  <path fill="#34A853" d="M12 22c2.8 0 5.1-.9 6.8-2.5l-3.2-2.5c-.9.6-2.1 1-3.6 1-2.7 0-5-1.8-5.8-4.3H2.9v2.6C4.6 19.8 8 22 12 22z" />
                  <path fill="#FBBC05" d="M6.2 13.7c-.2-.6-.3-1.1-.3-1.7s.1-1.1.3-1.7V7.7H2.9C2.3 9 2 10.5 2 12s.3 3 .9 4.3l3.3-2.6z" />
                  <path fill="#EA4335" d="M12 6c1.5 0 2.9.5 3.9 1.5l2.9-2.9C17.1 3 14.8 2 12 2 8 2 4.6 4.2 2.9 7.7l3.3 2.6C7 7.8 9.3 6 12 6z" />
                </svg>
                <span>Continue with Google</span>
              </a>

              <div className="trust-list">
                <span>Read-only scope</span>
                <span className="trust-dot">&bull;</span>
                <span>AES-256 encrypted</span>
                <span className="trust-dot">&bull;</span>
                <span>Revoke anytime</span>
              </div>

              <div className="auth-divider" />

              <div className="mini-preview">
                <div className="mini-preview-head">
                  <span className="mini-wa-dot" />
                  <span className="mini-preview-app">Live Alert Preview</span>
                  <span className="mini-preview-time">6:30 AM</span>
                </div>
                <div className="mini-preview-title">Android Architecture Assessment</div>
                <div className="mini-preview-msg">
                  Good morning! Due today at 5:00&nbsp;PM &mdash; did you submit it?
                </div>
                <div className="mini-progress-wrap">
                  <div className="mini-progress-label">
                    <span>Today&apos;s Work Done</span>
                    <strong>2 / 3 (67%)</strong>
                  </div>
                  <div className="mini-progress-track">
                    <div className="mini-progress-fill" />
                  </div>
                </div>
              </div>

              <div className="auth-legal">
                <a href="/privacy">Privacy Policy</a>
                <span>&middot;</span>
                <a href="/terms">Terms of Service</a>
              </div>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
