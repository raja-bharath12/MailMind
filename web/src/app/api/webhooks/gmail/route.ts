import { NextRequest } from "next/server";
import { analyzeEmailMessage } from "@/lib/analyzer";
import { extractSenderKey, getCategoryGroup, shouldKeepActiveReminder } from "@/lib/categories";
import { buildTokenAad, decryptToken } from "@/lib/crypto";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import { fetchGmailHistoryAddedMessages, refreshGoogleAccessToken } from "@/lib/gmail";
import { isCancellationText } from "@/lib/smart_extract";
import { buildSafePushPayload, sendFcmToUser, sendWebPushToUser } from "@/lib/push";
import { verifyPubSubPushAuth } from "@/lib/pubsub";
import { jsonNoStore } from "@/lib/security";
import { formatDateOrDateTimeInZone, normalizeTimeZone } from "@/lib/timezone";

export const runtime = "nodejs";
const ONE_HOUR_MS = 60 * 60 * 1000;

export async function POST(request: NextRequest) {
  const authorized = await verifyPubSubPushAuth(request.headers.get("authorization"));
  if (!authorized) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { message?: { data?: string } };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonNoStore({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const encoded = body.message?.data?.trim();
  if (!encoded) {
    return jsonNoStore({ ok: true, ignored: true });
  }

  let emailAddress = "";
  let incomingHistoryId = "";
  try {
    const decoded = JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as {
      emailAddress?: string;
      historyId?: string | number;
    };
    emailAddress = String(decoded.emailAddress ?? "").trim().toLowerCase();
    incomingHistoryId = String(decoded.historyId ?? "").trim();
  } catch {
    return jsonNoStore({ error: "Invalid Pub/Sub data payload" }, { status: 400 });
  }

  if (!emailAddress || !incomingHistoryId) {
    return jsonNoStore({ ok: true, ignored: true });
  }

  await ensureSchemaUpgrades();
  const sql = getSql();
  const accounts = (await sql`
    SELECT ga.id, ga.user_id, ga.email, ga.refresh_token_encrypted, ga.history_id,
           u.timezone, u.email AS primary_email,
           COALESCE(np.new_mail_enabled, TRUE) AS new_mail_enabled,
           COALESCE(np.hide_lock_details, FALSE) AS hide_lock_details
    FROM google_accounts ga
    JOIN users u ON u.id = ga.user_id
    LEFT JOIN notification_prefs np ON np.user_id = ga.user_id
    WHERE LOWER(ga.email) = ${emailAddress}
      AND ga.enabled = TRUE
      AND ga.refresh_token_encrypted IS NOT NULL
  `) as Array<{
    id: number;
    user_id: string;
    email: string;
    refresh_token_encrypted: string;
    history_id: string | null;
    timezone: string | null;
    primary_email: string;
    new_mail_enabled: boolean;
    hide_lock_details: boolean;
  }>;

  const now = Date.now();
  let created = 0;
  let dateChanged = 0;

  for (const acct of accounts) {
    try {
      const startHistoryId = acct.history_id?.trim();
      if (!startHistoryId) {
        await sql`UPDATE google_accounts SET history_id = ${incomingHistoryId} WHERE id = ${acct.id}`;
        continue;
      }

      const { plaintext: refreshToken } = decryptToken(
        acct.refresh_token_encrypted,
        buildTokenAad(acct.user_id, acct.email)
      );
      const accessToken = await refreshGoogleAccessToken(refreshToken);
      const history = await fetchGmailHistoryAddedMessages(accessToken, startHistoryId);

      if (history.expired) {
        await sql`UPDATE google_accounts SET history_id = ${incomingHistoryId} WHERE id = ${acct.id}`;
        continue;
      }

      const userTz = normalizeTimeZone(acct.timezone || "UTC");
      const ruleRows = (await sql`
        SELECT sender_key, rule FROM sender_rules WHERE user_id = ${acct.user_id}
      `) as Array<{ sender_key: string; rule: string }>;
      const ruleMap = new Map(ruleRows.map((r) => [r.sender_key.toLowerCase(), r.rule]));

      let hookFiltered = 0;
      let hookReview = 0;
      let hookCreated = 0;

      for (const msg of history.messages) {
        if (isCancellationText(`${msg.subject} ${msg.body.slice(0, 600)}`)) {
          await sql`
            UPDATE reminders
            SET is_cancelled = TRUE,
                deadline_changed_at = ${now},
                notified_main_at = 0,
                notified_followup_at = 0
            WHERE user_id = ${acct.user_id}
              AND source_type = 'EMAIL'
              AND source_id = ${acct.email}
              AND external_id = ${msg.externalId}
              AND status = 'ACTIVE'
          `;
          continue;
        }
        const senderKey = extractSenderKey(msg.sender);
        const matchedRule = (ruleMap.get(senderKey) ?? ruleMap.get(senderKey.split("@")[1] ?? "") ?? null) as
          | "MUTE"
          | "IMPORTANT"
          | "REJECT_TRACK"
          | null;

        const analyzed = analyzeEmailMessage(
          { ...msg, senderRule: matchedRule },
          { timeZone: userTz, nowMillis: now }
        );
        if (!analyzed) {
          hookFiltered++;
          continue;
        }
        const group = getCategoryGroup(analyzed.taskCategory, analyzed.title, analyzed.subject, analyzed.sourceSentence);
        if (!shouldKeepActiveReminder(group, analyzed.deadlineMillis, now, 0, userTz)) {
          hookFiltered++;
          continue;
        }

        const existing = (await sql`
          SELECT id, deadline_millis, is_edited, status
          FROM reminders
          WHERE user_id = ${acct.user_id}
            AND source_type = 'EMAIL'
            AND source_id = ${acct.email}
            AND external_id = ${analyzed.externalId}
          LIMIT 1
        `) as Array<{ id: number; deadline_millis: number; is_edited: boolean; status: string }>;

        let notifyReminderId: number | null = null;
        let eventType: "NEW_MAIL" | "DATE_CHANGED" | null = null;

        if (existing.length === 0) {
          const inserted = (await sql`
            INSERT INTO reminders (
              user_id, source_type, source_id, external_id, title, task_category,
              sender, subject, source_sentence, deadline_millis, previous_deadline_millis,
              deadline_changed_at, has_time, custom_remind_at_millis,
              morning_reminder_enabled, followup_check_enabled, priority, score,
              confidence, needs_review, review_reason, is_edited, status,
              is_unsure, source_deleted, created_at
            ) VALUES (
              ${acct.user_id}, 'EMAIL', ${acct.email}, ${analyzed.externalId}, ${analyzed.title}, ${analyzed.taskCategory},
              ${analyzed.sender}, ${analyzed.subject}, ${analyzed.sourceSentence}, ${analyzed.deadlineMillis}, 0,
              0, ${analyzed.hasTime}, 0,
              TRUE, TRUE, ${analyzed.priority}, ${analyzed.score},
              ${analyzed.confidence}, ${analyzed.needsReview}, ${analyzed.reviewReason}, FALSE, 'ACTIVE',
              ${analyzed.isUnsure}, ${analyzed.sourceDeleted}, ${now}
            )
            ON CONFLICT (user_id, source_type, source_id, external_id) DO NOTHING
            RETURNING id
          `) as Array<{ id: number }>;
          if (inserted.length > 0 && !analyzed.needsReview) {
            created++;
            hookCreated++;
            notifyReminderId = Number(inserted[0].id);
            eventType = "NEW_MAIL";
          } else if (inserted.length > 0 && analyzed.needsReview) {
            hookReview++;
          }
        } else if (existing[0].status === "ACTIVE" && !existing[0].is_edited) {
          const prev = Number(existing[0].deadline_millis);
          if (Math.abs(analyzed.deadlineMillis - prev) > ONE_HOUR_MS && analyzed.isDeadlineChangeSignal) {
            await sql`
              UPDATE reminders
              SET previous_deadline_millis = ${prev},
                  deadline_changed_at = ${now},
                  deadline_millis = ${analyzed.deadlineMillis},
                  has_time = ${analyzed.hasTime},
                  source_sentence = ${analyzed.sourceSentence},
                  notified_main_at = 0,
                  notified_followup_at = 0
              WHERE id = ${existing[0].id} AND user_id = ${acct.user_id}
            `;
            dateChanged++;
            notifyReminderId = Number(existing[0].id);
            eventType = "DATE_CHANGED";
          }
        }

        if (notifyReminderId && eventType && acct.new_mail_enabled) {
          const dueLabel = formatDateOrDateTimeInZone(analyzed.deadlineMillis, analyzed.hasTime, userTz);
          const accountLabel = acct.email.toLowerCase() === acct.primary_email.toLowerCase() ? "Personal" : "College";
          const payload = buildSafePushPayload({
            reminderId: notifyReminderId,
            title: analyzed.title,
            timeLabel: eventType === "DATE_CHANGED" ? `Date moved to ${dueLabel}` : `New deadline · ${dueLabel}`,
            accountLabel,
            eventType,
            scheduledFor: now,
            hideLockDetails: acct.hide_lock_details
          });
          await Promise.all([
            sendWebPushToUser(acct.user_id, payload),
            sendFcmToUser(acct.user_id, payload)
          ]);
        }
      }

      if (history.messages.length > 0) {
        await sql`
          INSERT INTO sync_runs (user_id, account_email, scanned, filtered, needs_review, tasks_created, created_at)
          VALUES (${acct.user_id}, ${acct.email}, ${history.messages.length}, ${hookFiltered}, ${hookReview}, ${hookCreated}, ${now})
        `;
      }

      await sql`
        UPDATE google_accounts
        SET history_id = ${history.latestHistoryId || incomingHistoryId}, last_sync_millis = ${now}
        WHERE id = ${acct.id}
      `;
    } catch {
      // Acknowledge Pub/Sub safely after error logging avoided to prevent infinite retries on revoked tokens.
    }
  }

  return jsonNoStore({ ok: true, created, dateChanged });
}
