import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import { isValidPushEndpoint } from "@/lib/push";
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
  const rl = checkRateLimit("push_subscribe", user.id, 20, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  let body: {
    endpoint?: string;
    keys?: { p256dh?: string; auth?: string };
    deviceLabel?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonNoStore({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const endpoint = body.endpoint?.trim() ?? "";
  const p256dh = body.keys?.p256dh?.trim() ?? "";
  const auth = body.keys?.auth?.trim() ?? "";
  const deviceLabel = String(body.deviceLabel ?? "Browser").trim().slice(0, 80);

  if (!isValidPushEndpoint(endpoint) || p256dh.length < 16 || p256dh.length > 512 || auth.length < 8 || auth.length > 256) {
    return jsonNoStore({ error: "Valid push subscription required" }, { status: 400 });
  }

  await ensureSchemaUpgrades();
  const sql = getSql();
  const now = Date.now();
  // Prevent cross-user endpoint hijacking: only update an existing endpoint if owned by the same user.
  const rows = (await sql`
    INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, device_label, created_at)
    VALUES (${user.id}, ${endpoint}, ${p256dh}, ${auth}, ${deviceLabel}, ${now})
    ON CONFLICT (endpoint) DO UPDATE SET
      p256dh = EXCLUDED.p256dh,
      auth = EXCLUDED.auth,
      device_label = EXCLUDED.device_label
    WHERE push_subscriptions.user_id = ${user.id}
    RETURNING id
  `) as Array<{ id: number }>;

  if (rows.length === 0) {
    return jsonNoStore({ error: "This push endpoint is already bound to another account." }, { status: 409 });
  }

  return jsonNoStore({ ok: true });
}
