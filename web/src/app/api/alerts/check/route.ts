import { metric } from "@vercel/functions";
import { NextRequest } from "next/server";
import { buildFollowupQuestion, buildMorningMessage, computeMorning630Millis } from "@/lib/analyzer";
import { authenticateRequest } from "@/lib/auth";
import {
  BILLING_OVERDUE_WINDOW_MS,
  clampTzOffset,
  getBillingDaysOverdue,
  getCategoryGroup,
  startOfDayWithOffset,
  toYmdWithOffset
} from "@/lib/categories";
import { getSql } from "@/lib/db";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";
import type { AlertKind, NotificationDTO, Priority, SourceType, TaskCategory } from "@/lib/types";

const FOLLOWUP_DELAY_MS = 15 * 60 * 1000;

export async function POST(request: NextRequest) {
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }
  const rl = checkRateLimit("alerts_check", user.id, 30, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  let tzOffset = 0;
  try {
    const text = await request.text();
    if (text.trim()) {
      const parsed = JSON.parse(text) as { tzOffset?: number };
      tzOffset = clampTzOffset(parsed.tzOffset);
    }
  } catch {
    tzOffset = 0;
  }

  const sql = getSql();
  const now = Date.now();
  const todayStart = startOfDayWithOffset(now, tzOffset);
  const todayYmd = toYmdWithOffset(now, tzOffset);

  const active = (await sql`
    SELECT * FROM reminders WHERE user_id = ${user.id} AND status = 'ACTIVE'
  `) as Record<string, unknown>[];

  const triggered: NotificationDTO[] = [];

  for (const r of active) {
    const id = Number(r.id);
    const title = String(r.title);
    const sender = String(r.sender);
    const subject = String(r.subject ?? "");
    const sourceSentence = String(r.source_sentence ?? "");
    const sourceType = String(r.source_type) as SourceType;
    const priority = String(r.priority) as Priority;
    const category = String(r.task_category) as TaskCategory;
    const deadlineMillis = Number(r.deadline_millis);
    const customAt = Number(r.custom_remind_at_millis);
    const morningEnabled = Boolean(r.morning_reminder_enabled);
    const followupEnabled = Boolean(r.followup_check_enabled);
    const notifiedMainAt = Number(r.notified_main_at);
    const notifiedFollowupAt = Number(r.notified_followup_at);

    const group = getCategoryGroup(category, title, subject, sourceSentence);

    // Billing overdue daily escalation: remind ONCE every day for up to 7 days past due as day count increases.
    if (group === "billing" && deadlineMillis < todayStart && deadlineMillis >= todayStart - BILLING_OVERDUE_WINDOW_MS) {
      const alreadyRemindedToday = notifiedMainAt > 0 && toYmdWithOffset(notifiedMainAt, tzOffset) === todayYmd;
      const snoozePending = customAt > now;
      if (!alreadyRemindedToday && !snoozePending) {
        const daysOverdue = getBillingDaysOverdue(deadlineMillis, now, tzOffset);
        const dueLabel = new Date(deadlineMillis).toLocaleDateString("en-US", { month: "short", day: "numeric" });
        const message = `Billing overdue by ${daysOverdue} day${daysOverdue === 1 ? "" : "s"} (due ${dueLabel}). Please complete "${title}"${sender ? ` — ${sender}` : ""}.`;

        await sql`UPDATE reminders SET notified_main_at = ${now} WHERE id = ${id} AND user_id = ${user.id}`;
        const rows = (await sql`
          INSERT INTO notifications (user_id, reminder_id, kind, title, sender, source_type, priority, message, deadline_millis, fired_at_millis, is_read)
          VALUES (${user.id}, ${id}, 'DUE', ${title}, ${sender}, ${sourceType}, 'HIGH', ${message}, ${deadlineMillis}, ${now}, FALSE)
          RETURNING *
        `) as Record<string, unknown>[];
        triggered.push({
          id: Number(rows[0].id),
          reminderId: id,
          kind: "DUE",
          title,
          sender,
          sourceType,
          priority: "HIGH",
          message,
          deadlineMillis,
          firedAtMillis: now,
          isRead: false
        });
      }
      continue;
    }

    // Never fire alerts for expired Work/Other events or Billing older than 7 days.
    if (deadlineMillis < todayStart) {
      continue;
    }

    const morningAt = computeMorning630Millis(deadlineMillis);
    const mainTrigger =
      customAt > 0
        ? customAt
        : morningEnabled && morningAt < deadlineMillis && morningAt <= now
          ? morningAt
          : deadlineMillis - 2 * 60 * 60 * 1000;

    if (mainTrigger <= now && notifiedMainAt < mainTrigger) {
      const kind: AlertKind = customAt === 0 && morningEnabled && mainTrigger === morningAt ? "MORNING" : "DUE";
      const dueLabel = new Date(deadlineMillis).toLocaleString("en-US", {
        month: "short", day: "numeric", hour: "numeric", minute: "2-digit"
      });
      const message =
        kind === "MORNING"
          ? buildMorningMessage(category, title, dueLabel)
          : `Reminder due at ${dueLabel}${sender ? ` (${sender})` : ""}.`;

      await sql`UPDATE reminders SET notified_main_at = ${now} WHERE id = ${id} AND user_id = ${user.id}`;
      const rows = (await sql`
        INSERT INTO notifications (user_id, reminder_id, kind, title, sender, source_type, priority, message, deadline_millis, fired_at_millis, is_read)
        VALUES (${user.id}, ${id}, ${kind}, ${title}, ${sender}, ${sourceType}, ${priority}, ${message}, ${deadlineMillis}, ${now}, FALSE)
        RETURNING *
      `) as Record<string, unknown>[];
      triggered.push({
        id: Number(rows[0].id),
        reminderId: id,
        kind,
        title,
        sender,
        sourceType,
        priority,
        message,
        deadlineMillis,
        firedAtMillis: now,
        isRead: false
      });
    }

    const followAt = Math.max(deadlineMillis, customAt) + FOLLOWUP_DELAY_MS;
    if (followupEnabled && followAt <= now && notifiedFollowupAt < followAt) {
      const message = buildFollowupQuestion(category, title);
      await sql`UPDATE reminders SET notified_followup_at = ${now} WHERE id = ${id} AND user_id = ${user.id}`;
      const rows = (await sql`
        INSERT INTO notifications (user_id, reminder_id, kind, title, sender, source_type, priority, message, deadline_millis, fired_at_millis, is_read)
        VALUES (${user.id}, ${id}, 'FOLLOWUP', ${title}, ${sender}, ${sourceType}, ${priority}, ${message}, ${deadlineMillis}, ${now}, FALSE)
        RETURNING *
      `) as Record<string, unknown>[];
      triggered.push({
        id: Number(rows[0].id),
        reminderId: id,
        kind: "FOLLOWUP",
        title,
        sender,
        sourceType,
        priority,
        message,
        deadlineMillis,
        firedAtMillis: now,
        isRead: false
      });
    }
  }

  if (triggered.length > 0) {
    metric("mailmind.alerts.triggered", triggered.length, { outcome: "success" });
  }
  return jsonNoStore({ triggered });
}
