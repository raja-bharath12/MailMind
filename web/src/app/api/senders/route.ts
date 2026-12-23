import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { extractSenderKey } from "@/lib/categories";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";

export async function GET(request: NextRequest) {
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await ensureSchemaUpgrades();
    const sql = getSql();
    const rows = (await sql`
      SELECT id, sender_key, rule, reject_count, created_at
      FROM sender_rules
      WHERE user_id = ${user.id}
      ORDER BY created_at DESC
    `) as Array<{ id: number; sender_key: string; rule: string; reject_count: number; created_at: number }>;
    return jsonNoStore({
      rules: rows.map((r) => ({
        id: Number(r.id),
        senderKey: String(r.sender_key),
        rule: String(r.rule),
        rejectCount: Number(r.reject_count ?? 0),
        createdAt: Number(r.created_at)
      }))
    });
  } catch {
    return jsonNoStore({ rules: [] });
  }
}

export async function POST(request: NextRequest) {
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }
  const rl = checkRateLimit("sender_rules", user.id, 30, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  let body: { sender?: string; displayName?: string; rule?: "MUTE" | "IMPORTANT" };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonNoStore({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const senderKey = extractSenderKey(body.sender ?? "");
  const displayHint = typeof body.displayName === "string"
    ? body.displayName.replace(/<[^>]*>/g, "").replace(/^["']+|["']+$/g, "").trim().toLowerCase().slice(0, 80)
    : "";
  const rule = body.rule === "IMPORTANT" ? "IMPORTANT" : body.rule === "MUTE" ? "MUTE" : null;
  if (!senderKey || !rule) {
    return jsonNoStore({ error: "Valid sender and rule (MUTE or IMPORTANT) required" }, { status: 400 });
  }

  try {
    await ensureSchemaUpgrades();
    const sql = getSql();
    const now = Date.now();
    await sql`
      INSERT INTO sender_rules (user_id, sender_key, rule, reject_count, created_at)
      VALUES (${user.id}, ${senderKey}, ${rule}, 0, ${now})
      ON CONFLICT (user_id, sender_key) DO UPDATE SET rule = EXCLUDED.rule, created_at = EXCLUDED.created_at
    `;

    // Use POSITION() instead of LIKE so %, _, or \ in sender names can never act as SQL wildcards.
    const matchName = displayHint.length >= 3 ? displayHint : senderKey;
    if (rule === "MUTE") {
      await sql`
        UPDATE reminders
        SET status = 'DISMISSED', needs_review = FALSE
        WHERE user_id = ${user.id}
          AND status = 'ACTIVE'
          AND (POSITION(${senderKey} IN LOWER(sender)) > 0 OR POSITION(${matchName} IN LOWER(sender)) > 0)
      `;
    } else {
      await sql`
        UPDATE reminders
        SET priority = 'HIGH', score = GREATEST(score, 85), needs_review = FALSE, confidence = 100
        WHERE user_id = ${user.id}
          AND status = 'ACTIVE'
          AND (POSITION(${senderKey} IN LOWER(sender)) > 0 OR POSITION(${matchName} IN LOWER(sender)) > 0)
      `;
    }
    return jsonNoStore({ ok: true, senderKey, rule });
  } catch {
    return jsonNoStore({ error: "Failed to save sender rule" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }

  const id = Number(request.nextUrl.searchParams.get("id") ?? "0");
  if (!Number.isInteger(id) || id <= 0) {
    return jsonNoStore({ error: "Invalid rule id" }, { status: 400 });
  }

  try {
    await ensureSchemaUpgrades();
    const sql = getSql();
    await sql`DELETE FROM sender_rules WHERE id = ${id} AND user_id = ${user.id}`;
    return jsonNoStore({ ok: true });
  } catch {
    return jsonNoStore({ error: "Failed to remove sender rule" }, { status: 500 });
  }
}
