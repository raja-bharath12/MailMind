import { metric } from "@vercel/functions";
import { NextRequest } from "next/server";
import {
  authenticateRequest,
  getAppOrigin,
  HOST_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME
} from "@/lib/auth";
import { buildTokenAad, decryptToken } from "@/lib/crypto";
import { getSql } from "@/lib/db";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";

export async function DELETE(request: NextRequest) {
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }

  const rl = checkRateLimit("account_delete", user.id, 5, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  try {
    const sql = getSql();
    const accounts = (await sql`
      SELECT email, refresh_token_encrypted
      FROM google_accounts
      WHERE user_id = ${user.id}
    `) as Array<{ email: string; refresh_token_encrypted: string | null }>;

    // Best-effort revocation at Google so the disconnected token is invalidated immediately.
    for (const account of accounts) {
      if (!account.refresh_token_encrypted) continue;
      try {
        const { plaintext } = decryptToken(
          account.refresh_token_encrypted,
          buildTokenAad(user.id, account.email)
        );
        await fetch("https://oauth2.googleapis.com/revoke", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: plaintext }),
          cache: "no-store"
        });
      } catch {
        // Proceed with deleting local user data even if Google revocation fails or token was already revoked.
      }
    }

    // Cascading foreign keys wipe google_accounts, reminders, and notifications.
    await sql`DELETE FROM users WHERE id = ${user.id}`;
    metric("mailmind.account.deleted", 1, { outcome: "success" });

    const isHttps = getAppOrigin(request).startsWith("https://");
    const response = jsonNoStore({ ok: true });
    response.cookies.set(SESSION_COOKIE_NAME, "", {
      httpOnly: true,
      secure: isHttps,
      sameSite: "lax",
      path: "/",
      maxAge: 0
    });
    if (isHttps) {
      response.cookies.set(HOST_SESSION_COOKIE_NAME, "", {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
        maxAge: 0
      });
    }
    return response;
  } catch {
    metric("mailmind.account.deleted", 1, { outcome: "error" });
    return jsonNoStore({ error: "Failed to delete account data" }, { status: 500 });
  }
}
