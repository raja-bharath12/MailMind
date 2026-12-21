import { metric } from "@vercel/functions";
import { NextRequest } from "next/server";
import { buildFollowupQuestion } from "@/lib/analyzer";
import { authenticateRequest } from "@/lib/auth";
import {
  BILLING_OVERDUE_WINDOW_MS,
  clampTzOffset,
  DAY_MS,
  getBillingDaysOverdue,
  getBillingSubLabel,
  isDayBeforeAlertCandidate,
  isSecurityAlertText,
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
  let selectedAccount = "";
  try {
    const text = await request.text();
    if (text.trim()) {
      const parsed = JSON.parse(text) as { tzOffset?: number; account?: string };
      tzOffset = clampTzOffset(parsed.tzOffset);
      if (typeof parsed.account === "string") {
        selectedAccount = parsed.account.trim().toLowerCase();
      }
    }
  } catch {
    tzOffset = 0;
  }

  const sql = getSql();
  const now = Date.now();
  const todayStart = startOfDayWithOffset(now, tzOffset);
  const todayYmd = toYmdWithOffset(now, tzOffset);
  const tomorrowYmd = toYmdWithOffset(todayStart + DAY_MS, tzOffset);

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
    const sourceId = String(r.source_id ?? "").toLowerCase();
    const priority = String(r.priority) as Priority;
    const category = String(r.task_category) as TaskCategory;
    const deadlineMillis = Number(r.deadline_millis);
    const customAt = Number(r.custom_remind_at_millis);
    const followupEnabled = Boolean(r.followup_check_enabled);
    const notifiedMainAt = Number(r.notified_main_at);
    const notifiedFollowupAt = Number(r.notified_followup_at);

    // Scope alert dispatch when caller is viewing a specific account.
    if (selectedAccount && sourceType === "EMAIL" && sourceId !== selectedAccount) {
      continue;
    }

    const dueYmd = toYmdWithOffset(deadlineMillis, tzOffset);
    const isSecurity = isSecurityAlertText(category, title, subject, sourceSentence);
    const isDayBeforeType = !isSecurity && isDayBeforeAlertCandidate(category, title, subject, sourceSentence);
    const subLabel = isSecurity ? "Security Alert" : isDayBeforeType ? getBillingSubLabel(title, subject, sourceSentence) : "Due Today";
    const alreadyAlertedToday = notifiedMainAt > 0 && toYmdWithOffset(notifiedMainAt, tzOffset) === todayYmd;
    const snoozePending = customAt > now;

    // 0. High-priority account security warning (last 7 days + today).
    if (isSecurity && deadlineMillis >= todayStart - BILLING_OVERDUE_WINDOW_MS) {
      if (!alreadyAlertedToday && !snoozePending) {
        const message = `Security alert${sender ? ` from ${sender}` : ""}: "${title}". Review immediately and ignore if recognized.`;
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

    // 1. Overdue payment / e-bill / delivery / bus booking (past 1–7 days): daily escalating alert.
    if (isDayBeforeType && deadlineMillis < todayStart && deadlineMillis >= todayStart - BILLING_OVERDUE_WINDOW_MS) {
      if (!alreadyAlertedToday && !snoozePending) {
        const daysOverdue = getBillingDaysOverdue(deadlineMillis, now, tzOffset);
        const dueLabel = new Date(deadlineMillis).toLocaleDateString("en-US", { month: "short", day: "numeric" });
        const message = `${subLabel} overdue by ${daysOverdue} day${daysOverdue === 1 ? "" : "s"} (due ${dueLabel}). Please check "${title}"${sender ? ` — ${sender}` : ""}.`;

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

    // 2. Day-before (Tomorrow) alert for payment, e-bill, delivery, and bus booking.
    if (isDayBeforeType && dueYmd === tomorrowYmd) {
      if (!alreadyAlertedToday && !snoozePending) {
        const timeLabel = new Date(deadlineMillis).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
        const message = `Tomorrow (${timeLabel}) · ${subLabel}: "${title}"${sender ? ` — ${sender}` : ""}.`;
        await sql`UPDATE reminders SET notified_main_at = ${now} WHERE id = ${id} AND user_id = ${user.id}`;
        const rows = (await sql`
          INSERT INTO notifications (user_id, reminder_id, kind, title, sender, source_type, priority, message, deadline_millis, fired_at_millis, is_read)
          VALUES (${user.id}, ${id}, 'MORNING', ${title}, ${sender}, ${sourceType}, ${priority}, ${message}, ${deadlineMillis}, ${now}, FALSE)
          RETURNING *
        `) as Record<string, unknown>[];
        triggered.push({
          id: Number(rows[0].id),
          reminderId: id,
          kind: "MORNING",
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
      continue;
    }

    // 3. Current date (Today) due mail — show immediately on the due date in Alerts.
    if (dueYmd === todayYmd) {
      if (!alreadyAlertedToday && !snoozePending) {
        const kind: AlertKind = "DUE";
        const timeLabel = new Date(deadlineMillis).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
        const message = isDayBeforeType
          ? `Due today (${timeLabel}) · ${subLabel}: "${title}"${sender ? ` — ${sender}` : ""}.`
          : `Due today (${timeLabel}): "${title}"${sender ? ` (${sender})` : ""}.`;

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
  }

  if (triggered.length > 0) {
    metric("mailmind.alerts.triggered", triggered.length, { outcome: "success" });
  }
  return jsonNoStore({ triggered });
}
