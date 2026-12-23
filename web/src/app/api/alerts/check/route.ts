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
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import { DEFAULT_NOTIFICATION_PREFS, isWithinQuietHours, type NotificationPrefs } from "@/lib/notify_schedule";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";
import { formatShortDateInZone, formatTimeInZone, getZonedParts, isValidTimeZone, normalizeTimeZone } from "@/lib/timezone";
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
  let requestedTimeZone: string | null = null;
  let selectedAccount = "";
  try {
    const text = await request.text();
    if (text.trim()) {
      const parsed = JSON.parse(text) as { tzOffset?: number; timezone?: string; account?: string };
      tzOffset = clampTzOffset(parsed.tzOffset);
      if (isValidTimeZone(parsed.timezone)) {
        requestedTimeZone = parsed.timezone.trim();
      }
      if (typeof parsed.account === "string") {
        selectedAccount = parsed.account.trim().toLowerCase();
      }
    }
  } catch {
    tzOffset = 0;
  }

  const sql = getSql();
  await ensureSchemaUpgrades();

  let userTimeZone = normalizeTimeZone(requestedTimeZone, tzOffset);
  if (!requestedTimeZone) {
    const tzRows = (await sql`SELECT timezone FROM users WHERE id = ${user.id} LIMIT 1`) as Array<{ timezone?: string }>;
    if (isValidTimeZone(tzRows[0]?.timezone)) {
      userTimeZone = tzRows[0]!.timezone!;
    }
  }

  const now = Date.now();
  const todayStart = startOfDayWithOffset(now, tzOffset, userTimeZone);
  const todayYmd = toYmdWithOffset(now, tzOffset, userTimeZone);
  const tomorrowYmd = toYmdWithOffset(todayStart + DAY_MS, tzOffset, userTimeZone);
  const localNowHour = getZonedParts(now, userTimeZone).hour;

  const prefRows = (await sql`
    SELECT * FROM notification_prefs WHERE user_id = ${user.id} LIMIT 1
  `) as Record<string, unknown>[];
  const prefs: NotificationPrefs = prefRows.length === 0
    ? DEFAULT_NOTIFICATION_PREFS
    : {
        morningEnabled: Boolean(prefRows[0].morning_enabled),
        oneDayEnabled: Boolean(prefRows[0].one_day_enabled),
        twoHoursEnabled: Boolean(prefRows[0].two_hours_enabled),
        atDeadlineEnabled: Boolean(prefRows[0].at_deadline_enabled),
        followupEnabled: Boolean(prefRows[0].followup_enabled),
        newMailEnabled: Boolean(prefRows[0].new_mail_enabled),
        quietStartHour: Number(prefRows[0].quiet_start_hour ?? 22),
        quietEndHour: Number(prefRows[0].quiet_end_hour ?? 6),
        hideLockDetails: Boolean(prefRows[0].hide_lock_details)
      };
  const inQuietHours = isWithinQuietHours(localNowHour, prefs.quietStartHour, prefs.quietEndHour);

  // Skip alerts already delivered via Web Push/FCM in the last 18 hours so open tabs don't duplicate them.
  const recentPushRows = (await sql`
    SELECT reminder_id, event_type FROM notification_log
    WHERE user_id = ${user.id} AND sent_at >= ${now - 18 * 60 * 60 * 1000}
  `) as Array<{ reminder_id: number; event_type: string }>;
  const pushedEventKeys = new Set<string>(
    recentPushRows.map((row) => `${Number(row.reminder_id)}:${String(row.event_type)}`)
  );

  // Never send alerts for low-confidence "Needs review" or cancelled reminders.
  const active = (await sql`
    SELECT * FROM reminders
    WHERE user_id = ${user.id}
      AND status = 'ACTIVE'
      AND COALESCE(needs_review, FALSE) = FALSE
      AND COALESCE(is_cancelled, FALSE) = FALSE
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
    const hasTime = r.has_time === undefined ? true : Boolean(r.has_time);
    const customAt = Number(r.custom_remind_at_millis);
    const followupEnabled = Boolean(r.followup_check_enabled);
    const notifiedMainAt = Number(r.notified_main_at);
    const notifiedFollowupAt = Number(r.notified_followup_at);

    if (selectedAccount && sourceType === "EMAIL" && sourceId !== selectedAccount) {
      continue;
    }

    const dueYmd = toYmdWithOffset(deadlineMillis, tzOffset, userTimeZone);
    const isSecurity = isSecurityAlertText(category, title, subject, sourceSentence);
    const isDayBeforeType = !isSecurity && isDayBeforeAlertCandidate(category, title, subject, sourceSentence);
    const subLabel = isSecurity ? "Security Alert" : isDayBeforeType ? getBillingSubLabel(title, subject, sourceSentence) : "Due Today";
    const alreadyAlertedToday = notifiedMainAt > 0 && toYmdWithOffset(notifiedMainAt, tzOffset, userTimeZone) === todayYmd;
    const snoozePending = customAt > now;
    const timeSuffix = hasTime ? ` (${formatTimeInZone(deadlineMillis, userTimeZone, tzOffset)})` : "";
    const displayTitle = prefs.hideLockDetails ? "MailMind reminder" : title;
    const displaySender = prefs.hideLockDetails ? "" : sender;
    const snoozeDueNow = customAt > 0 && customAt <= now && now - customAt <= 15 * 60 * 1000;
    const exactDeadlineNow = hasTime && prefs.atDeadlineEnabled && deadlineMillis <= now && now - deadlineMillis <= 15 * 60 * 1000;
    const pushedTodayMain =
      pushedEventKeys.has(`${id}:MORNING`) ||
      pushedEventKeys.has(`${id}:AT_DEADLINE`) ||
      pushedEventKeys.has(`${id}:TWO_HOURS`);

    if (isSecurity && deadlineMillis >= todayStart - BILLING_OVERDUE_WINDOW_MS) {
      if (!alreadyAlertedToday && !snoozePending) {
        const message = prefs.hideLockDetails
          ? "Security alert · Open MailMind to review."
          : `Security alert${sender ? ` from ${sender}` : ""}: "${title}". Review immediately and ignore if recognized.`;
        await sql`UPDATE reminders SET notified_main_at = ${now} WHERE id = ${id} AND user_id = ${user.id}`;
        const rows = (await sql`
          INSERT INTO notifications (user_id, reminder_id, kind, title, sender, source_type, priority, message, deadline_millis, fired_at_millis, is_read)
          VALUES (${user.id}, ${id}, 'DUE', ${displayTitle}, ${displaySender}, ${sourceType}, 'HIGH', ${message}, ${deadlineMillis}, ${now}, FALSE)
          RETURNING *
        `) as Record<string, unknown>[];
        triggered.push({
          id: Number(rows[0].id),
          reminderId: id,
          kind: "DUE",
          title: displayTitle,
          sender: displaySender,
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

    if (isDayBeforeType && deadlineMillis < todayStart && deadlineMillis >= todayStart - BILLING_OVERDUE_WINDOW_MS) {
      if (!inQuietHours && !alreadyAlertedToday && !snoozePending) {
        const daysOverdue = getBillingDaysOverdue(deadlineMillis, now, tzOffset, userTimeZone);
        const dueLabel = formatShortDateInZone(deadlineMillis, userTimeZone, tzOffset);
        const message = prefs.hideLockDetails
          ? `${subLabel} overdue by ${daysOverdue} day${daysOverdue === 1 ? "" : "s"} · Tap to view details.`
          : `${subLabel} overdue by ${daysOverdue} day${daysOverdue === 1 ? "" : "s"} (due ${dueLabel}). Please check "${title}"${sender ? ` — ${sender}` : ""}.`;
        await sql`UPDATE reminders SET notified_main_at = ${now} WHERE id = ${id} AND user_id = ${user.id}`;
        const rows = (await sql`
          INSERT INTO notifications (user_id, reminder_id, kind, title, sender, source_type, priority, message, deadline_millis, fired_at_millis, is_read)
          VALUES (${user.id}, ${id}, 'DUE', ${displayTitle}, ${displaySender}, ${sourceType}, 'HIGH', ${message}, ${deadlineMillis}, ${now}, FALSE)
          RETURNING *
        `) as Record<string, unknown>[];
        triggered.push({
          id: Number(rows[0].id),
          reminderId: id,
          kind: "DUE",
          title: displayTitle,
          sender: displaySender,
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

    if (isDayBeforeType && dueYmd === tomorrowYmd) {
      if (prefs.oneDayEnabled && !inQuietHours && !alreadyAlertedToday && !snoozePending && !pushedEventKeys.has(`${id}:ONE_DAY`)) {
        const message = prefs.hideLockDetails
          ? `Tomorrow${timeSuffix} · ${subLabel}. Tap to view details.`
          : `Tomorrow${timeSuffix} · ${subLabel}: "${title}"${sender ? ` — ${sender}` : ""}.`;
        await sql`UPDATE reminders SET notified_main_at = ${now} WHERE id = ${id} AND user_id = ${user.id}`;
        const rows = (await sql`
          INSERT INTO notifications (user_id, reminder_id, kind, title, sender, source_type, priority, message, deadline_millis, fired_at_millis, is_read)
          VALUES (${user.id}, ${id}, 'MORNING', ${displayTitle}, ${displaySender}, ${sourceType}, ${priority}, ${message}, ${deadlineMillis}, ${now}, FALSE)
          RETURNING *
        `) as Record<string, unknown>[];
        triggered.push({
          id: Number(rows[0].id),
          reminderId: id,
          kind: "MORNING",
          title: displayTitle,
          sender: displaySender,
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

    if (dueYmd === todayYmd || snoozeDueNow) {
      const canFireMain = snoozeDueNow || exactDeadlineNow || (!inQuietHours && prefs.morningEnabled);
      if (canFireMain && !alreadyAlertedToday && !snoozePending && !pushedTodayMain) {
        const kind: AlertKind = "DUE";
        const message = prefs.hideLockDetails
          ? snoozeDueNow
            ? "Snoozed reminder · Tap to view details."
            : `Due today${timeSuffix} · Tap to view details.`
          : snoozeDueNow
            ? `Snoozed reminder${timeSuffix}: "${title}"${sender ? ` (${sender})` : ""}.`
            : isDayBeforeType
              ? `Due today${timeSuffix} · ${subLabel}: "${title}"${sender ? ` — ${sender}` : ""}.`
              : `Due today${timeSuffix}: "${title}"${sender ? ` (${sender})` : ""}.`;

        await sql`UPDATE reminders SET notified_main_at = ${now} WHERE id = ${id} AND user_id = ${user.id}`;
        const rows = (await sql`
          INSERT INTO notifications (user_id, reminder_id, kind, title, sender, source_type, priority, message, deadline_millis, fired_at_millis, is_read)
          VALUES (${user.id}, ${id}, ${kind}, ${displayTitle}, ${displaySender}, ${sourceType}, ${priority}, ${message}, ${deadlineMillis}, ${now}, FALSE)
          RETURNING *
        `) as Record<string, unknown>[];
        triggered.push({
          id: Number(rows[0].id),
          reminderId: id,
          kind,
          title: displayTitle,
          sender: displaySender,
          sourceType,
          priority,
          message,
          deadlineMillis,
          firedAtMillis: now,
          isRead: false
        });
      }
    }

    // Check follow-up outside `dueYmd === todayYmd` so late-night deadlines still ask after midnight.
    const followAt = Math.max(deadlineMillis, customAt) + FOLLOWUP_DELAY_MS;
    if (
      hasTime &&
      prefs.followupEnabled &&
      !inQuietHours &&
      followAt <= now &&
      followAt >= todayStart - DAY_MS &&
      notifiedFollowupAt < followAt &&
      !pushedEventKeys.has(`${id}:FOLLOWUP`)
    ) {
      const message = prefs.hideLockDetails
        ? "Completed? Open MailMind to mark done or snooze."
        : buildFollowupQuestion(category, title);
      await sql`UPDATE reminders SET notified_followup_at = ${now} WHERE id = ${id} AND user_id = ${user.id}`;
      const rows = (await sql`
        INSERT INTO notifications (user_id, reminder_id, kind, title, sender, source_type, priority, message, deadline_millis, fired_at_millis, is_read)
        VALUES (${user.id}, ${id}, 'FOLLOWUP', ${displayTitle}, ${displaySender}, ${sourceType}, ${priority}, ${message}, ${deadlineMillis}, ${now}, FALSE)
        RETURNING *
      `) as Record<string, unknown>[];
      triggered.push({
        id: Number(rows[0].id),
        reminderId: id,
        kind: "FOLLOWUP",
        title: displayTitle,
        sender: displaySender,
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
  return jsonNoStore({ triggered, timeZone: userTimeZone });
}
