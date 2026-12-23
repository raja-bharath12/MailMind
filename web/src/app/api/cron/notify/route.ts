import { NextRequest } from "next/server";
import { timingSafeEqualStrings } from "@/lib/crypto";
import { buildTokenAad, decryptToken } from "@/lib/crypto";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import { refreshGoogleAccessToken, watchGmailInbox } from "@/lib/gmail";
import {
  DEFAULT_NOTIFICATION_PREFS,
  findDueScheduledEvents,
  type NotificationPrefs
} from "@/lib/notify_schedule";
import { buildSafePushPayload, isFcmConfigured, isWebPushConfigured, sendFcmToUser, sendWebPushToUser } from "@/lib/push";
import { isPubSubConfigured } from "@/lib/pubsub";
import { checkRateLimit } from "@/lib/rateLimit";
import { getClientIpHashSource, jsonNoStore } from "@/lib/security";
import { normalizeTimeZone } from "@/lib/timezone";

export const runtime = "nodejs";

function verifyCronSecret(request: NextRequest): boolean {
  const configured = process.env.CRON_SECRET?.trim() ?? "";
  if (configured.length < 16) return false;
  const auth = request.headers.get("authorization") ?? "";
  const headerSecret = request.headers.get("x-cron-secret") ?? "";
  const candidate = auth.startsWith("Bearer ") ? auth.slice(7).trim() : headerSecret.trim();
  if (!candidate) return false;
  return timingSafeEqualStrings(candidate, configured);
}

async function handleCron(request: NextRequest) {
  const rl = checkRateLimit("cron_notify", getClientIpHashSource(request), 12, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }
  if (!verifyCronSecret(request)) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }

  await ensureSchemaUpgrades();
  const sql = getSql();
  const now = Date.now();

  const users = (await sql`
    SELECT id, email, timezone FROM users
  `) as Array<{ id: string; email: string; timezone?: string }>;

  let checkedReminders = 0;
  let sentWebPush = 0;
  let sentFcm = 0;
  let skippedDuplicate = 0;
  let watchesRenewed = 0;

  for (const user of users) {
    const userTz = normalizeTimeZone(user.timezone || "UTC");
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

    const [subCountRows, tokenCountRows] = await Promise.all([
      isWebPushConfigured()
        ? sql`SELECT COUNT(*)::int AS cnt FROM push_subscriptions WHERE user_id = ${user.id}`
        : Promise.resolve([{ cnt: 0 }]),
      isFcmConfigured()
        ? sql`SELECT COUNT(*)::int AS cnt FROM device_tokens WHERE user_id = ${user.id}`
        : Promise.resolve([{ cnt: 0 }])
    ]);
    const canDeliverPush =
      Number((subCountRows as Array<{ cnt?: number }>)[0]?.cnt ?? 0) > 0 ||
      Number((tokenCountRows as Array<{ cnt?: number }>)[0]?.cnt ?? 0) > 0;

    const activeReminders = (await sql`
      SELECT id, title, sender, source_type, source_id, priority,
             deadline_millis, has_time, custom_remind_at_millis, status, needs_review
      FROM reminders
      WHERE user_id = ${user.id}
        AND status = 'ACTIVE'
        AND COALESCE(needs_review, FALSE) = FALSE
        AND COALESCE(is_cancelled, FALSE) = FALSE
    `) as Array<Record<string, unknown>>;

    for (const r of activeReminders) {
      checkedReminders++;
      if (!canDeliverPush) {
        continue;
      }
      const reminderId = Number(r.id);
      const dueEvents = findDueScheduledEvents({
        deadlineMillis: Number(r.deadline_millis),
        hasTime: r.has_time === undefined ? true : Boolean(r.has_time),
        customRemindAtMillis: Number(r.custom_remind_at_millis ?? 0),
        status: String(r.status),
        needsReview: Boolean(r.needs_review),
        timeZone: userTz,
        nowMillis: now,
        prefs
      });

      for (const evt of dueEvents) {
        // Exactly-once guard using UNIQUE(reminder_id, event_type, scheduled_for)
        const logged = (await sql`
          INSERT INTO notification_log (user_id, reminder_id, event_type, scheduled_for, channel, sent_at)
          VALUES (${user.id}, ${reminderId}, ${evt.eventType}, ${Math.trunc(evt.scheduledFor)}, 'push', ${now})
          ON CONFLICT (reminder_id, event_type, scheduled_for) DO NOTHING
          RETURNING id
        `) as Array<{ id: number }>;

        if (logged.length === 0) {
          skippedDuplicate++;
          continue;
        }

        const sourceId = String(r.source_id ?? "");
        const accountLabel =
          String(r.source_type) === "EMAIL"
            ? sourceId.toLowerCase() === user.email.toLowerCase()
              ? "Personal"
              : /\.edu|\.ac\./i.test(sourceId)
                ? "College"
                : sourceId
            : String(r.source_type);

        const payload = buildSafePushPayload({
          reminderId,
          title: String(r.title),
          timeLabel: evt.timeLabel,
          accountLabel,
          eventType: evt.eventType,
          scheduledFor: Math.trunc(evt.scheduledFor),
          hideLockDetails: prefs.hideLockDetails
        });

        const [wp, fcm] = await Promise.all([
          sendWebPushToUser(user.id, payload),
          sendFcmToUser(user.id, payload)
        ]);
        sentWebPush += wp.sent;
        sentFcm += fcm.sent;

        // If every push channel failed transiently, release the log lock so the next cron run can retry.
        if (wp.sent === 0 && fcm.sent === 0) {
          await sql`DELETE FROM notification_log WHERE id = ${Number(logged[0].id)} AND user_id = ${user.id}`;
          continue;
        }

        const kind = evt.eventType === "MORNING" ? "MORNING" : evt.eventType === "FOLLOWUP" ? "FOLLOWUP" : "DUE";
        await sql`
          INSERT INTO notifications (user_id, reminder_id, kind, title, sender, source_type, priority, message, deadline_millis, fired_at_millis, is_read)
          VALUES (
            ${user.id}, ${reminderId}, ${kind}, ${payload.title}, ${prefs.hideLockDetails ? "" : String(r.sender ?? "")},
            ${String(r.source_type ?? "EMAIL")}, ${String(r.priority ?? "MEDIUM")},
            ${payload.body}, ${Number(r.deadline_millis)}, ${now}, FALSE
          )
        `;
      }
    }

    // Renew any Gmail watch expiring within 24 hours when Pub/Sub is configured.
    if (isPubSubConfigured()) {
      const expiringSoon = now + 24 * 60 * 60 * 1000;
      const accts = (await sql`
        SELECT id, email, refresh_token_encrypted
        FROM google_accounts
        WHERE user_id = ${user.id}
          AND enabled = TRUE
          AND refresh_token_encrypted IS NOT NULL
          AND watch_expiration < ${expiringSoon}
      `) as Array<{ id: number; email: string; refresh_token_encrypted: string }>;

      const topicName = process.env.GMAIL_PUBSUB_TOPIC!.trim();
      for (const acct of accts) {
        try {
          const { plaintext } = decryptToken(acct.refresh_token_encrypted, buildTokenAad(user.id, acct.email));
          const accessToken = await refreshGoogleAccessToken(plaintext);
          const watch = await watchGmailInbox(accessToken, topicName);
          await sql`
            UPDATE google_accounts
            SET history_id = ${watch.historyId}, watch_expiration = ${watch.expiration}
            WHERE id = ${acct.id} AND user_id = ${user.id}
          `;
          watchesRenewed++;
        } catch {
          // Continue other accounts cleanly.
        }
      }
    }
  }

  return jsonNoStore({
    ok: true,
    checkedReminders,
    sentWebPush,
    sentFcm,
    skippedDuplicate,
    watchesRenewed
  });
}

export async function POST(request: NextRequest) {
  return handleCron(request);
}

export async function GET(request: NextRequest) {
  return handleCron(request);
}
