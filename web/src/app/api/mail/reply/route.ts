import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { buildTokenAad, decryptToken } from "@/lib/crypto";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import { refreshGoogleAccessToken, sendGmailReply } from "@/lib/gmail";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";

export const runtime = "nodejs";

/**
 * Sends a reply email ONLY when:
 * 1. The user explicitly opted in to `gmail.send` for the connected account, AND
 * 2. The client passes `confirmed: true` after displaying the confirmation step.
 */
export async function POST(request: NextRequest) {
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }
  const rl = checkRateLimit("mail_reply", user.id, 10, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  let body: {
    accountEmail?: string;
    to?: string;
    subject?: string;
    body?: string;
    threadId?: string;
    inReplyTo?: string;
    confirmed?: boolean;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonNoStore({ error: "Invalid JSON payload" }, { status: 400 });
  }

  if (body.confirmed !== true) {
    return jsonNoStore({ error: "Confirmation is required before sending mail." }, { status: 400 });
  }
  const to = String(body.to ?? "").trim();
  const subject = String(body.subject ?? "").replace(/[\r\n\0]+/g, " ").trim().slice(0, 200);
  const messageBody = String(body.body ?? "").trim().slice(0, 5000);
  const singleEmailRe = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/;
  const threadId = typeof body.threadId === "string" && /^[a-zA-Z0-9_-]{6,64}$/.test(body.threadId.trim())
    ? body.threadId.trim()
    : undefined;
  const inReplyTo = typeof body.inReplyTo === "string"
    ? body.inReplyTo.replace(/[\r\n\0]+/g, "").trim().slice(0, 250)
    : undefined;
  if (!singleEmailRe.test(to) || to.length > 254 || !subject || !messageBody) {
    return jsonNoStore({ error: "A single valid recipient email, subject, and reply text are required." }, { status: 400 });
  }

  await ensureSchemaUpgrades();
  const sql = getSql();
  const targetEmail = String(body.accountEmail ?? user.email).trim().toLowerCase();
  const rows = (await sql`
    SELECT email, refresh_token_encrypted, COALESCE(send_enabled, FALSE) AS send_enabled
    FROM google_accounts
    WHERE user_id = ${user.id} AND LOWER(email) = ${targetEmail} AND enabled = TRUE
    LIMIT 1
  `) as Array<{ email: string; refresh_token_encrypted: string | null; send_enabled: boolean }>;

  if (rows.length === 0 || !rows[0].refresh_token_encrypted) {
    return jsonNoStore({ error: "Connected account not found." }, { status: 404 });
  }
  if (!rows[0].send_enabled) {
    return jsonNoStore(
      { error: "Reply permission (gmail.send) is not enabled for this account.", needsSendScope: true },
      { status: 403 }
    );
  }

  try {
    const { plaintext } = decryptToken(rows[0].refresh_token_encrypted, buildTokenAad(user.id, rows[0].email));
    const accessToken = await refreshGoogleAccessToken(plaintext);
    const result = await sendGmailReply(accessToken, {
      to,
      subject,
      body: messageBody,
      threadId,
      inReplyTo
    });
    return jsonNoStore({ ok: true, id: result.id });
  } catch {
    return jsonNoStore({ error: "Could not send reply right now. Check send permission in Connections." }, { status: 502 });
  }
}
