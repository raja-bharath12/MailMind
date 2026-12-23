import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { buildTokenAad, decryptToken } from "@/lib/crypto";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import { refreshGoogleAccessToken, watchGmailInbox } from "@/lib/gmail";
import { isPubSubConfigured } from "@/lib/pubsub";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }
  const rl = checkRateLimit("gmail_watch", user.id, 10, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  if (!isPubSubConfigured()) {
    return jsonNoStore(
      { ok: false, configured: false, error: "GMAIL_PUBSUB_TOPIC / PUBSUB_AUDIENCE not configured." },
      { status: 503 }
    );
  }

  const topicName = process.env.GMAIL_PUBSUB_TOPIC!.trim();
  await ensureSchemaUpgrades();
  const sql = getSql();
  const accounts = (await sql`
    SELECT id, email, refresh_token_encrypted
    FROM google_accounts
    WHERE user_id = ${user.id} AND enabled = TRUE AND refresh_token_encrypted IS NOT NULL
  `) as Array<{ id: number; email: string; refresh_token_encrypted: string }>;

  let renewed = 0;
  let failed = 0;
  for (const acct of accounts) {
    try {
      const { plaintext } = decryptToken(acct.refresh_token_encrypted, buildTokenAad(user.id, acct.email));
      const accessToken = await refreshGoogleAccessToken(plaintext);
      const watch = await watchGmailInbox(accessToken, topicName);
      await sql`
        UPDATE google_accounts
        SET history_id = ${watch.historyId}, watch_expiration = ${watch.expiration}
        WHERE id = ${acct.id} AND user_id = ${user.id}
      `;
      renewed++;
    } catch {
      failed++;
    }
  }
  return jsonNoStore({ ok: failed === 0, renewed, failed });
}
