import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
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
  const rl = checkRateLimit("push_unsubscribe", user.id, 20, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  let body: { endpoint?: string; all?: boolean } = {};
  try {
    const txt = await request.text();
    if (txt.trim()) body = JSON.parse(txt) as typeof body;
  } catch {
    body = {};
  }

  await ensureSchemaUpgrades();
  const sql = getSql();
  if (body.all) {
    await sql`DELETE FROM push_subscriptions WHERE user_id = ${user.id}`;
  } else if (typeof body.endpoint === "string" && body.endpoint.trim()) {
    await sql`DELETE FROM push_subscriptions WHERE user_id = ${user.id} AND endpoint = ${body.endpoint.trim()}`;
  } else {
    await sql`DELETE FROM push_subscriptions WHERE user_id = ${user.id}`;
  }

  return jsonNoStore({ ok: true });
}
