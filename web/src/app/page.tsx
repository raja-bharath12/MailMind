import { getServerSessionUser } from "@/lib/auth";
import MailMindClient from "@/components/MailMindClient";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const user = await getServerSessionUser();

  if (!user) {
    return (
      <main className="login-wrap">
        <div className="login-grid">
          <div>
            <h1 className="hero-title">Turn mail and messages into deadlines you never miss.</h1>
            <p className="hero-sub">
              MailMind reads recent emails (read-only), extracts assessments, interviews, and due dates, schedules 6:30 AM morning reminders plus completion checks, and tracks your progress across PC, tablet, and phone.
            </p>
          </div>
          <div className="signin-card">
            <h2>Sign in to MailMind</h2>
            <p>Read-only Gmail access. Only extracted dates, titles, and source sentences are stored. Never full email bodies or OTPs.</p>
            <a className="google-link" href="/api/auth/google">
              Sign in with Google
            </a>
            <div className="legal-row">
              <a href="/privacy">Privacy Policy</a>
              <a href="/terms">Terms of Service</a>
            </div>
          </div>
        </div>
      </main>
    );
  }

  return <MailMindClient user={user} />;
}
