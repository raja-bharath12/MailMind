import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { buildTokenAad, decryptToken } from "@/lib/crypto";
import { getSql } from "@/lib/db";
import { fetchGmailThreadOrMessage, refreshGoogleAccessToken } from "@/lib/gmail";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore } from "@/lib/security";

const SAFE_ID = /^[a-zA-Z0-9_-]{6,64}$/;

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }
  const rl = checkRateLimit("mail_detail", user.id, 40, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded", errorCode: "rate_limited" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  const { id } = await context.params;
  const cleanId = (id ?? "").trim();
  if (!SAFE_ID.test(cleanId)) {
    return jsonNoStore({ error: "Invalid email id" }, { status: 400 });
  }

  const requestedEmail = (request.nextUrl.searchParams.get("account") ?? "").trim().toLowerCase();
  const sql = getSql();
  const accounts = (await sql`
    SELECT id, email, refresh_token_encrypted
    FROM google_accounts
    WHERE user_id = ${user.id} AND enabled = TRUE
    ORDER BY id ASC
  `) as Array<{ id: number; email: string; refresh_token_encrypted: string | null }>;

  if (accounts.length === 0) {
    return jsonNoStore({ ok: false, errorCode: "no_connected_account" }, { status: 404 });
  }

  const account = requestedEmail
    ? accounts.find((a) => a.email.toLowerCase() === requestedEmail) ?? accounts[0]
    : accounts[0];

  if (!account.refresh_token_encrypted) {
    return jsonNoStore({ ok: false, errorCode: "missing_refresh_token" }, { status: 401 });
  }

  try {
    const { plaintext: refreshToken } = decryptToken(
      account.refresh_token_encrypted,
      buildTokenAad(user.id, account.email)
    );
    const accessToken = await refreshGoogleAccessToken(refreshToken);
    const detail = await fetchGmailThreadOrMessage(accessToken, cleanId);
    if (!detail) {
      return jsonNoStore({ ok: false, errorCode: "not_found" }, { status: 404 });
    }

    const authParam = `?authuser=${encodeURIComponent(account.email)}&nocheckbrowser`;
    const gmailThreadUrl = `https://mail.google.com/mail/${authParam}#all/${encodeURIComponent(detail.threadId)}`;
    const gmailExactUrl = detail.rfc822MessageId
      ? `https://mail.google.com/mail/${authParam}#search/${encodeURIComponent(`rfc822msgid:${detail.rfc822MessageId}`)}`
      : gmailThreadUrl;

    return jsonNoStore({
      ok: true,
      accountEmail: account.email,
      mail: {
        ...detail,
        gmailThreadUrl,
        gmailExactUrl
      }
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    const code = msg.includes("GMAIL_HTTP_429")
      ? "rate_limited"
      : msg.includes("GMAIL_HTTP_403_SCOPE_MISSING")
        ? "gmail_scope_missing"
        : msg.includes("GMAIL_HTTP_403_API_DISABLED")
          ? "gmail_api_disabled"
          : msg.includes("GMAIL_HTTP_401") || msg.includes("TOKEN_REFRESH_FAILED")
            ? "token_expired"
            : "sync_failed";
    return jsonNoStore({ ok: false, errorCode: code }, { status: code === "rate_limited" ? 429 : 502 });
  }
}
