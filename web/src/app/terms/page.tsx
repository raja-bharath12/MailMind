export const dynamic = "force-dynamic";

export default function TermsPage() {
  return (
    <main className="legal-page">
      <h1>MailMind Terms of Service</h1>
      <p>Effective date: December 21, 2026</p>
      <h2>Service description</h2>
      <p>MailMind extracts time-based reminders from connected email accounts and optional user-submitted items, helping you track deadlines and completion progress.</p>
      <h2>Acceptable use</h2>
      <p>You may only connect Google accounts that you own or have explicit authorization to access. Do not attempt to bypass authentication, abuse API endpoints, or submit unlawful content.</p>
      <h2>Availability &amp; accuracy</h2>
      <p>Automated date extraction may occasionally misread ambiguous dates. Always verify critical deadlines directly in your original message or calendar.</p>
      <p><a href="/">Back to MailMind</a></p>
    </main>
  );
}
