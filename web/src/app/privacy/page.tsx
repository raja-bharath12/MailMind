export const dynamic = "force-dynamic";

export default function PrivacyPage() {
  return (
    <main className="legal-page">
      <h1>MailMind Privacy Policy</h1>
      <p>Effective date: December 21, 2026</p>
      <h2>What MailMind accesses</h2>
      <p>MailMind uses a two-step Google sign-in flow. First, you sign in with basic Google profile details (name and email). Only after you explicitly check the in-app permission box and confirm on Google&apos;s consent screen does MailMind request read-only Gmail access (<code>https://www.googleapis.com/auth/gmail.readonly</code>) solely to identify upcoming deadlines, assessments, interviews, bills, e-bills, deliveries, and bus bookings.</p>
      <h2>What we store — and what we never store</h2>
      <p>MailMind stores only extracted action items (title, sender display name, due date, category, priority, and the short sentence containing the deadline). Full email bodies, full SMS messages, and OTP/verification codes are never stored in our database or logged. When you view an email via &ldquo;Go to Mail&rdquo;, it is streamed directly from Gmail over HTTPS with <code>no-store</code> caching and never persisted.</p>
      <h2>Security &amp; encryption</h2>
      <p>All traffic is enforced over HTTPS with strict transport security (HSTS) and Content Security Policy (CSP) nonces. OAuth refresh tokens are encrypted at rest with AES-256-GCM using HKDF-SHA256 derived keys bound to each account. Session cookies are signed with HMAC-SHA512 using <code>HttpOnly</code>, <code>Secure</code>, and <code>SameSite=Lax</code> flags. User workspaces are strictly isolated per account.</p>
      <h2>Google API Limited Use Disclosure</h2>
      <p>MailMind&apos;s use and transfer of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements. We never sell user data, never use Gmail data for advertising, and never share it with third-party brokers.</p>
      <h2>Data retention &amp; deletion</h2>
      <p>You can remove individual reminders or secondary linked accounts at any time, or use <strong>Delete account &amp; data</strong> inside MailMind to immediately revoke Google OAuth access and permanently delete all stored account data, reminders, and notifications. You may also revoke access anytime from your Google Account permissions page.</p>
      <h2>Contact</h2>
      <p>For privacy questions, support, or manual data deletion requests, contact <a href="mailto:bharathraja171@gmail.com">bharathraja171@gmail.com</a>.</p>
      <p><a href="/">Back to MailMind</a></p>
    </main>
  );
}
