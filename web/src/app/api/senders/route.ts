import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { extractSenderKey } from "@/lib/categories";
import { ensureSenderRulesTable, getSql } from "@/lib/db";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";

export async function GET(request: NextRequest) {
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await ensureSenderRulesTable();
    const sql = getSql();
    const rows = (await sql`
      SELECT id, sender_key, rule, created_at
      FROM sender_rules
      WHERE user_id = ${user.id}
      ORDER BY created_at DESC
    `) as Array<{ id: number; sender_key: string; rule: "MUTE" | "IMPORTANT"; created_at: number }>;
    return jsonNoStore({
      rules: rows.map((r) => ({
        id: Number(r.id),
        senderKey: String(r.sender_key),
        rule: String(r.rule),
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
    await ensureSenderRulesTable();
    const sql = getSql();
    const now = Date.now();
    await sql`
      INSERT INTO sender_rules (user_id, sender_key, rule, created_at)
      VALUES (${user.id}, ${senderKey}, ${rule}, ${now})
      ON CONFLICT (user_id, sender_key) DO UPDATE SET rule = EXCLUDED.rule, created_at = EXCLUDED.created_at
    `;

    // Apply immediately to existing reminders matching either sender email or display name.
    const matchEmail = `%${senderKey}%`;
    const matchName = displayHint.length >= 3 ? `%${displayHint}%` : matchEmail;
    if (rule === "MUTE") {
      await sql`
        UPDATE reminders
        SET status = 'DISMISSED'
        WHERE user_id = ${user.id}
          AND status = 'ACTIVE'
          AND (LOWER(sender) LIKE ${matchEmail} OR LOWER(sender) LIKE ${matchName})
      `;
    } else {
      await sql`
        UPDATE reminders
        SET priority = 'HIGH', score = GREATEST(score, 85)
        WHERE user_id = ${user.id}
          AND status = 'ACTIVE'
          AND (LOWER(sender) LIKE ${matchEmail} OR LOWER(sender) LIKE ${matchName})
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
    await ensureSenderRulesTable();
    const sql = getSql();
    await sql`DELETE FROM sender_rules WHERE id = ${id} AND user_id = ${user.id}`;
    return jsonNoStore({ ok: true });
  } catch {
    return jsonNoStore({ error: "Failed to remove sender rule" }, { status: 500 });
  }
}
