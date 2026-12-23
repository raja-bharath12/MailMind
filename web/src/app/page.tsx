import { getServerSessionUser } from "@/lib/auth";
import MailMindClient from "@/components/MailMindClient";

export const dynamic = "force-dynamic";

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  server_config: "Sign-in is temporarily unavailable. Please try again shortly.",
  invalid_state: "Your sign-in session expired. Please try again.",
  access_denied: "Google sign-in was cancelled. Click below whenever you are ready.",
  scope_denied: "Read-only Gmail permission is required to find your upcoming deadlines.",
  rate_limited: "Too many sign-in attempts. Please wait a minute and try again.",
  token_exchange: "We could not complete sign-in with Google. Please try again.",
  no_access_token: "We could not complete sign-in with Google. Please try again.",
  userinfo_failed: "We could not load your Google account details. Please try again.",
  missing_profile: "Your Google account did not share an email address.",
  callback_error: "Something went wrong while signing you in. Please try again."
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
    <main className="signin-page">
      <div className="signin-backdrop" aria-hidden="true" />

      <section className="signin-box" aria-labelledby="signin-title">
        <div className="signin-brand">
          <svg width="40" height="40" viewBox="0 0 128 128" aria-hidden="true">
            <rect width="128" height="128" rx="30" fill="#0B0D0C" />
            <path d="M42 84V44L64 66L86 44V84" fill="none" stroke="#35C985" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M27 52C22.5 59.5 22.5 68.5 27 76" fill="none" stroke="#FFFFFF" strokeWidth="6.5" strokeLinecap="round" />
            <path d="M17 44C10 56 10 72 17 84" fill="none" stroke="#FFFFFF" strokeWidth="6.5" strokeLinecap="round" />
            <path d="M101 52C105.5 59.5 105.5 68.5 101 76" fill="none" stroke="#FFFFFF" strokeWidth="6.5" strokeLinecap="round" />
            <path d="M111 44C118 56 118 72 111 84" fill="none" stroke="#FFFFFF" strokeWidth="6.5" strokeLinecap="round" />
          </svg>
          <span className="signin-brand-name">MailMind</span>
        </div>

        <h1 id="signin-title" className="signin-title">
          Sign in to continue
        </h1>
        <p className="signin-subtitle">
          Keep track of your upcoming deadlines and reminders in one place.
        </p>

        {authErrorMessage && (
          <div className="signin-alert" role="alert">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z" />
            </svg>
            <span>{authErrorMessage}</span>
          </div>
        )}

        <a className="signin-google-btn" href="/api/auth/google">
          <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
            <path fill="#4285F4" d="M21.8 12.2c0-.7-.1-1.4-.2-2H12v3.9h5.5c-.2 1.2-1 2.3-2 3v2.5h3.2c1.9-1.7 3.1-4.3 3.1-7.4z" />
            <path fill="#34A853" d="M12 22c2.8 0 5.1-.9 6.8-2.5l-3.2-2.5c-.9.6-2.1 1-3.6 1-2.7 0-5-1.8-5.8-4.3H2.9v2.6C4.6 19.8 8 22 12 22z" />
            <path fill="#FBBC05" d="M6.2 13.7c-.2-.6-.3-1.1-.3-1.7s.1-1.1.3-1.7V7.7H2.9C2.3 9 2 10.5 2 12s.3 3 .9 4.3l3.3-2.6z" />
            <path fill="#EA4335" d="M12 6c1.5 0 2.9.5 3.9 1.5l2.9-2.9C17.1 3 14.8 2 12 2 8 2 4.6 4.2 2.9 7.7l3.3 2.6C7 7.8 9.3 6 12 6z" />
          </svg>
          <span>Continue with Google</span>
        </a>

        <p className="signin-terms">
          By continuing, you agree to the <a href="/terms">Terms of Service</a> and{" "}
          <a href="/privacy">Privacy Policy</a>.
        </p>
      </section>

      <footer className="signin-footer">
        &copy; {new Date().getFullYear()} MailMind
      </footer>
    </main>
  );
}
