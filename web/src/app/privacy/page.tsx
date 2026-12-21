export default function PrivacyPage() {
  return (
    <main className="legal-page">
      <h1>MailMind Privacy Policy</h1>
      <p>Effective date: December 21, 2026</p>
      <h2>What MailMind accesses</h2>
      <p>With your explicit Google OAuth consent, MailMind requests read-only access to Gmail (<code>https://www.googleapis.com/auth/gmail.readonly</code>) solely to identify upcoming deadlines, assessments, interviews, payments, and tasks.</p>
      <h2>What we store — and what we never store</h2>
      <p>MailMind stores only extracted action items (title, sender display name, due date, category, priority, and the short sentence containing the deadline). Full email bodies, full SMS messages, and OTP/verification codes are never stored or logged.</p>
      <h2>Google API Limited Use Disclosure</h2>
      <p>MailMind&apos;s use and transfer of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements. We never sell user data, never use Gmail data for advertising, and never share it with third-party brokers.</p>
      <h2>Data deletion</h2>
      <p>You can remove individual reminders at any time from inside MailMind, disconnect your Google account, or revoke MailMind access from your Google Account permissions page.</p>
      <p><a href="/">Back to MailMind</a></p>
    </main>
  );
}
