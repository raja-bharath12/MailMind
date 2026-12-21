import { metric } from "@vercel/functions";
import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { buildTokenAad, decryptToken } from "@/lib/crypto";
import { getSql } from "@/lib/db";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }

  const rl = checkRateLimit("account_unlink", user.id, 10, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  const { id } = await context.params;
  const accountId = Number(id);
  if (!Number.isInteger(accountId) || accountId <= 0) {
    return jsonNoStore({ error: "Invalid account id" }, { status: 400 });
  }

  try {
    const sql = getSql();
    const rows = (await sql`
      SELECT id, email, refresh_token_encrypted
      FROM google_accounts
      WHERE id = ${accountId} AND user_id = ${user.id}
      LIMIT 1
    `) as Array<{ id: number; email: string; refresh_token_encrypted: string | null }>;

    if (rows.length === 0) {
      return jsonNoStore({ error: "Account not found" }, { status: 404 });
    }
    const target = rows[0];
    if (target.email.toLowerCase() === user.email.toLowerCase()) {
      return jsonNoStore(
        { error: "Primary account cannot be unlinked here. Use Delete account & data to remove everything." },
        { status: 400 }
      );
    }

    // Best-effort revocation at Google for this linked account only.
    if (target.refresh_token_encrypted) {
      try {
        const { plaintext } = decryptToken(
          target.refresh_token_encrypted,
          buildTokenAad(user.id, target.email)
        );
        await fetch("https://oauth2.googleapis.com/revoke", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: plaintext }),
          cache: "no-store"
        });
      } catch {
        // Continue deleting local records even if token was already revoked.
      }
    }

    // Remove only this linked account's notifications, reminders, and account row.
    await sql`
      DELETE FROM notifications
      WHERE user_id = ${user.id}
        AND reminder_id IN (
          SELECT id FROM reminders
          WHERE user_id = ${user.id} AND source_type = 'EMAIL' AND LOWER(source_id) = LOWER(${target.email})
        )
    `;
    await sql`
      DELETE FROM reminders
      WHERE user_id = ${user.id} AND source_type = 'EMAIL' AND LOWER(source_id) = LOWER(${target.email})
    `;
    await sql`
      DELETE FROM google_accounts
      WHERE id = ${accountId} AND user_id = ${user.id}
    `;

    metric("mailmind.account.unlinked", 1, { outcome: "success" });
    return jsonNoStore({ ok: true });
  } catch {
    return jsonNoStore({ error: "Failed to remove linked account" }, { status: 500 });
  }
}
