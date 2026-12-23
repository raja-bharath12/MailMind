import { metric } from "@vercel/functions";
import { NextRequest } from "next/server";
import { looksLikeOtp } from "@/lib/analyzer";
import { authenticateRequest } from "@/lib/auth";
import { extractSenderKey } from "@/lib/categories";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";

const ALLOWED_PRIORITIES = new Set(["HIGH", "MEDIUM", "LOW"]);
const MIN_DEADLINE_MS = Date.UTC(2020, 0, 1);
const MAX_DEADLINE_MS = Date.UTC(2100, 0, 1);

export async function PATCH(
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
  const rl = checkRateLimit("reminders_mutate", user.id, 60, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  const { id } = await context.params;
  const reminderId = Number(id);
  if (!Number.isInteger(reminderId) || reminderId <= 0) {
    return jsonNoStore({ error: "Invalid id" }, { status: 400 });
  }

  let body: {
    action?: "done" | "reopen" | "snooze_1h" | "edit" | "confirm_task" | "mark_correct" | "not_deadline" | "not_important";
    title?: string;
    deadlineMillis?: number;
    hasTime?: boolean;
    priority?: "HIGH" | "MEDIUM" | "LOW";
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonNoStore({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const sql = getSql();
  await ensureSchemaUpgrades();
  const now = Date.now();

  if (body.action === "done") {
    await sql`
      UPDATE reminders
      SET status = 'DONE', completed_at_millis = ${now}, needs_review = FALSE
      WHERE id = ${reminderId} AND user_id = ${user.id}
    `;
    await sql`UPDATE notifications SET is_read = TRUE WHERE reminder_id = ${reminderId} AND user_id = ${user.id}`;
    metric("mailmind.reminders.completed", 1, { outcome: "success" });
    return jsonNoStore({ ok: true });
  }

  if (body.action === "confirm_task" || body.action === "mark_correct") {
    await sql`
      UPDATE reminders
      SET needs_review = FALSE,
          review_reason = '',
          review_outcome = 'CORRECT',
          reviewed_at = ${now},
          confidence = 100,
          is_unsure = FALSE,
          is_edited = TRUE,
          status = 'ACTIVE'
      WHERE id = ${reminderId} AND user_id = ${user.id}
    `;
    metric("mailmind.reminders.confirmed", 1, { outcome: "success" });
    return jsonNoStore({ ok: true, reviewOutcome: "CORRECT" });
  }

  if (body.action === "not_deadline" || body.action === "not_important") {
    const existing = (await sql`
      SELECT sender FROM reminders WHERE id = ${reminderId} AND user_id = ${user.id} LIMIT 1
    `) as Array<{ sender?: string }>;
    await sql`DELETE FROM notifications WHERE reminder_id = ${reminderId} AND user_id = ${user.id}`;
    await sql`
      UPDATE reminders
      SET status = 'DISMISSED',
          needs_review = FALSE,
          review_outcome = 'NOT_DEADLINE',
          reviewed_at = ${now},
          completed_at_millis = 0
      WHERE id = ${reminderId} AND user_id = ${user.id}
    `;

    let senderKey = "";
    let rejectCount = 0;
    let suggestMute = false;
    const rawSender = existing[0]?.sender ?? "";
    if (rawSender.trim()) {
      senderKey = extractSenderKey(rawSender);
      if (senderKey) {
        const upserted = (await sql`
          INSERT INTO sender_rules (user_id, sender_key, rule, reject_count, created_at)
          VALUES (${user.id}, ${senderKey}, 'REJECT_TRACK', 1, ${now})
          ON CONFLICT (user_id, sender_key) DO UPDATE SET
            reject_count = sender_rules.reject_count + 1,
            created_at = EXCLUDED.created_at
          RETURNING rule, reject_count
        `) as Array<{ rule: string; reject_count: number }>;
        rejectCount = Number(upserted[0]?.reject_count ?? 1);
        suggestMute = upserted[0]?.rule !== "MUTE" && rejectCount >= 2;
      }
    }
    metric("mailmind.reminders.rejected", 1, { suggestMute: String(suggestMute) });
    return jsonNoStore({ ok: true, senderKey, senderDisplay: rawSender, rejectCount, suggestMute });
  }

  if (body.action === "snooze_1h") {
    const snoozeAt = now + 60 * 60 * 1000;
    await sql`
      UPDATE reminders
      SET status = 'ACTIVE', custom_remind_at_millis = ${snoozeAt}, notified_main_at = 0, notified_followup_at = 0
      WHERE id = ${reminderId} AND user_id = ${user.id}
    `;
    await sql`UPDATE notifications SET is_read = TRUE WHERE reminder_id = ${reminderId} AND user_id = ${user.id}`;
    return jsonNoStore({ ok: true, snoozeAt });
  }

  if (body.action === "reopen") {
    await sql`
      UPDATE reminders
      SET status = 'ACTIVE', completed_at_millis = 0
      WHERE id = ${reminderId} AND user_id = ${user.id}
    `;
    return jsonNoStore({ ok: true });
  }

  const cleanTitle = typeof body.title === "string" ? body.title.trim().slice(0, 120) : null;
  if (cleanTitle && looksLikeOtp(cleanTitle)) {
    return jsonNoStore({ error: "OTP content is blocked for privacy" }, { status: 400 });
  }
  let cleanDeadline: number | null = null;
  if (body.deadlineMillis !== undefined) {
    const parsed = Number(body.deadlineMillis);
    if (!Number.isFinite(parsed) || parsed < MIN_DEADLINE_MS || parsed > MAX_DEADLINE_MS) {
      return jsonNoStore({ error: "Invalid deadlineMillis" }, { status: 400 });
    }
    cleanDeadline = Math.trunc(parsed);
  }
  let cleanPriority: string | null = null;
  if (body.priority !== undefined) {
    if (typeof body.priority !== "string" || !ALLOWED_PRIORITIES.has(body.priority)) {
      return jsonNoStore({ error: "Invalid priority" }, { status: 400 });
    }
    cleanPriority = body.priority;
  }
  const cleanHasTime = typeof body.hasTime === "boolean" ? body.hasTime : null;

  if ((cleanTitle && cleanTitle.length > 0) || cleanDeadline !== null || cleanPriority !== null || cleanHasTime !== null) {
    await sql`
      UPDATE reminders
      SET
        title = COALESCE(${cleanTitle && cleanTitle.length > 0 ? cleanTitle : null}, title),
        deadline_millis = COALESCE(${cleanDeadline}, deadline_millis),
        has_time = COALESCE(${cleanHasTime}, has_time),
        priority = COALESCE(${cleanPriority}, priority),
        is_unsure = FALSE,
        needs_review = FALSE,
        review_reason = '',
        review_outcome = 'FIXED_DATE',
        reviewed_at = ${now},
        confidence = 100,
        is_edited = TRUE,
        notified_main_at = CASE WHEN ${cleanDeadline} IS NOT NULL THEN 0 ELSE notified_main_at END,
        notified_followup_at = CASE WHEN ${cleanDeadline} IS NOT NULL THEN 0 ELSE notified_followup_at END
      WHERE id = ${reminderId} AND user_id = ${user.id}
    `;
  }
  return jsonNoStore({ ok: true });
}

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
  const rl = checkRateLimit("reminders_mutate", user.id, 60, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  const { id } = await context.params;
  const reminderId = Number(id);
  if (!Number.isInteger(reminderId) || reminderId <= 0) {
    return jsonNoStore({ error: "Invalid id" }, { status: 400 });
  }

  const sql = getSql();
  const rows = (await sql`
    SELECT source_type FROM reminders WHERE id = ${reminderId} AND user_id = ${user.id} LIMIT 1
  `) as Array<{ source_type: string }>;

  if (rows.length === 0) {
    return jsonNoStore({ ok: true });
  }

  await sql`DELETE FROM notifications WHERE reminder_id = ${reminderId} AND user_id = ${user.id}`;
  if (rows[0].source_type === "MANUAL") {
    await sql`DELETE FROM reminders WHERE id = ${reminderId} AND user_id = ${user.id}`;
  } else {
    await sql`
      UPDATE reminders SET status = 'DISMISSED', needs_review = FALSE, completed_at_millis = 0
      WHERE id = ${reminderId} AND user_id = ${user.id}
    `;
  }
  metric("mailmind.reminders.removed", 1, { sourceType: rows[0].source_type });
  return jsonNoStore({ ok: true });
}
