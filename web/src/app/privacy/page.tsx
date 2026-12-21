export const dynamic = "force-dynamic";

export default function PrivacyPage() {
  return (
    <main className="legal-page">
      <h1>MailMind Privacy Policy</h1>
      <p>Effective date: December 21, 2026</p>
      <h2>What MailMind accesses</h2>
      <p>With your explicit Google OAuth consent (using PKCE S256 and OpenID Connect verification), MailMind requests read-only access to Gmail (<code>https://www.googleapis.com/auth/gmail.readonly</code>) solely to identify upcoming deadlines, assessments, interviews, payments, and tasks.</p>
      <h2>What we store — and what we never store</h2>
      <p>MailMind stores only extracted action items (title, sender display name, due date, category, priority, and the short sentence containing the deadline). Full email bodies, full SMS messages, and OTP/verification codes are never stored or logged.</p>
      <h2>Security &amp; encryption</h2>
      <p>All traffic is enforced over HTTPS with strict transport security (HSTS) and Content Security Policy (CSP) protections. OAuth refresh tokens are encrypted at rest with AES-256-GCM using HKDF-SHA256 derived keys bound to each account. Session cookies are signed with HMAC-SHA512 using <code>HttpOnly</code>, <code>Secure</code>, and <code>SameSite=Lax</code> flags. Rate-limit identifiers are hashed with keyed HMAC-SHA512.</p>
      <h2>Google API Limited Use Disclosure</h2>
      <p>MailMind&apos;s use and transfer of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements. We never sell user data, never use Gmail data for advertising, and never share it with third-party brokers.</p>
      <h2>Data retention &amp; deletion</h2>
      <p>You can remove individual reminders at any time, or use <strong>Delete account &amp; data</strong> inside MailMind to immediately revoke Google OAuth access and permanently delete all stored account data, reminders, and notifications. You may also revoke access anytime from your Google Account permissions page.</p>
      <p><a href="/">Back to MailMind</a></p>
    </main>
  );
}
