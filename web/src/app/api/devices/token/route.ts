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
  const rl = checkRateLimit("device_token", user.id, 20, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  let body: { token?: string; platform?: string; deviceLabel?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonNoStore({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (token.length < 20 || token.length > 4096) {
    return jsonNoStore({ error: "Valid device token required" }, { status: 400 });
  }
  const platform = body.platform === "ios" || body.platform === "web" ? body.platform : "android";
  const deviceLabel = String(body.deviceLabel ?? platform).trim().slice(0, 80);

  await ensureSchemaUpgrades();
  const sql = getSql();
  const now = Date.now();
  // Prevent cross-user FCM token hijacking: only update an existing token if owned by the same user.
  const rows = (await sql`
    INSERT INTO device_tokens (user_id, token, platform, device_label, updated_at)
    VALUES (${user.id}, ${token}, ${platform}, ${deviceLabel}, ${now})
    ON CONFLICT (token) DO UPDATE SET
      platform = EXCLUDED.platform,
      device_label = EXCLUDED.device_label,
      updated_at = EXCLUDED.updated_at
    WHERE device_tokens.user_id = ${user.id}
    RETURNING id
  `) as Array<{ id: number }>;
  if (rows.length === 0) {
    return jsonNoStore({ error: "This device token is already registered to another account." }, { status: 409 });
  }
  return jsonNoStore({ ok: true });
}

export async function DELETE(request: NextRequest) {
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }

  let token = "";
  try {
    const txt = await request.text();
    if (txt.trim()) {
      const parsed = JSON.parse(txt) as { token?: string };
      token = typeof parsed.token === "string" ? parsed.token.trim() : "";
    }
  } catch {
    token = "";
  }

  await ensureSchemaUpgrades();
  const sql = getSql();
  if (token) {
    await sql`DELETE FROM device_tokens WHERE user_id = ${user.id} AND token = ${token}`;
  } else {
    await sql`DELETE FROM device_tokens WHERE user_id = ${user.id}`;
  }
  return jsonNoStore({ ok: true });
}
