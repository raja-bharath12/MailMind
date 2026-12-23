import { NextRequest } from "next/server";
import { analyzeEmailMessage } from "@/lib/analyzer";
import { extractSenderKey, getCategoryGroup, shouldKeepActiveReminder } from "@/lib/categories";
import { buildTokenAad, decryptToken, timingSafeEqualStrings } from "@/lib/crypto";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import {
  fetchGmailHistoryAddedMessages,
  fetchGmailPageSmart,
  getGmailProfileHistoryId,
  GMAIL_CRON_FALLBACK_QUERY,
  refreshGoogleAccessToken
} from "@/lib/gmail";
import { buildSafePushPayload, sendFcmToUser, sendWebPushToUser } from "@/lib/push";
import { checkRateLimit } from "@/lib/rateLimit";
import { getClientIpHashSource, jsonNoStore } from "@/lib/security";
import { isCancellationText } from "@/lib/smart_extract";
import { formatDateOrDateTimeInZone, normalizeTimeZone } from "@/lib/timezone";

export const runtime = "nodejs";
const ONE_HOUR_MS = 60 * 60 * 1000;

function verifyCronSecret(request: NextRequest): boolean {
  const configured = process.env.CRON_SECRET?.trim() ?? "";
  if (configured.length < 16) return false;
  const auth = request.headers.get("authorization") ?? "";
  const headerSecret = request.headers.get("x-cron-secret") ?? "";
  const candidate = auth.startsWith("Bearer ") ? auth.slice(7).trim() : headerSecret.trim();
  if (!candidate) return false;
  return timingSafeEqualStrings(candidate, configured);
}

/**
 * Background incremental Gmail sync endpoint designed for an external scheduler
 * (e.g., cron-job.org every 5–15 minutes with `Authorization: Bearer <CRON_SECRET>`).
 * Syncs ONLY newly arrived emails via Gmail's History API (or recent 7d fallback)
 * even when the user's phone or browser is completely closed, then sends Web Push/FCM
 * alerts for newly created actionable deadlines or date changes.
 */
async function handleCronSync(request: NextRequest) {
  const rl = checkRateLimit("cron_sync", getClientIpHashSource(request), 12, 60_000);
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

  const accounts = (await sql`
    SELECT ga.id, ga.user_id, ga.email, ga.refresh_token_encrypted, ga.history_id,
           u.timezone, u.email AS primary_email,
           COALESCE(np.new_mail_enabled, TRUE) AS new_mail_enabled,
           COALESCE(np.hide_lock_details, FALSE) AS hide_lock_details
    FROM google_accounts ga
    JOIN users u ON u.id = ga.user_id
    LEFT JOIN notification_prefs np ON np.user_id = ga.user_id
    WHERE ga.enabled = TRUE
      AND ga.needs_reconnect = FALSE
      AND ga.refresh_token_encrypted IS NOT NULL
    ORDER BY ga.last_sync_millis ASC
    LIMIT 25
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

  let syncedAccounts = 0;
  let scannedTotal = 0;
  let addedTotal = 0;
  let dateChangesTotal = 0;
  let failedAccounts = 0;

  for (const acct of accounts) {
    const startMs = performance.now();
    try {
      const { plaintext: refreshToken } = decryptToken(
        acct.refresh_token_encrypted,
        buildTokenAad(acct.user_id, acct.email)
      );
      const accessToken = await refreshGoogleAccessToken(refreshToken);

      let messages = [] as Awaited<ReturnType<typeof fetchGmailPageSmart>>["messages"];
      let nextHistoryId: string | null = acct.history_id?.trim() || null;
      let usedHistory = false;

      if (nextHistoryId) {
        const delta = await fetchGmailHistoryAddedMessages(accessToken, nextHistoryId);
        if (!delta.expired) {
          usedHistory = true;
          messages = delta.messages;
          nextHistoryId = delta.latestHistoryId || nextHistoryId;
        }
      }

      if (!usedHistory) {
        nextHistoryId = await getGmailProfileHistoryId(accessToken);
        const page = await fetchGmailPageSmart(accessToken, {
          query: GMAIL_CRON_FALLBACK_QUERY,
          maxResults: 25
        });
        messages = page.messages;
      }

      syncedAccounts++;
      scannedTotal += messages.length;

      const userTz = normalizeTimeZone(acct.timezone || "UTC");
      const ruleRows = (await sql`
        SELECT sender_key, rule FROM sender_rules WHERE user_id = ${acct.user_id}
      `) as Array<{ sender_key: string; rule: string }>;
      const ruleMap = new Map(ruleRows.map((r) => [r.sender_key.toLowerCase(), r.rule]));

      const externalIds = Array.from(new Set(messages.map((m) => m.externalId).filter(Boolean)));
      const existingMap = new Map<string, { id: number; deadline_millis: number; is_edited: boolean; status: string }>();
      if (externalIds.length > 0) {
        const rows = (await sql`
          SELECT id, external_id, deadline_millis, is_edited, status
          FROM reminders
          WHERE user_id = ${acct.user_id}
            AND source_type = 'EMAIL'
            AND source_id = ${acct.email}
            AND external_id = ANY(${externalIds})
        `) as Array<{ id: number; external_id: string; deadline_millis: number; is_edited: boolean; status: string }>;
        for (const r of rows) existingMap.set(r.external_id, r);
      }

      let filtered = 0;
      let needsReviewCount = 0;
      let tasksCreated = 0;

      for (const msg of messages) {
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
          filtered++;
          continue;
        }
        const group = getCategoryGroup(analyzed.taskCategory, analyzed.title, analyzed.subject, analyzed.sourceSentence);
        if (!shouldKeepActiveReminder(group, analyzed.deadlineMillis, now, 0, userTz)) {
          filtered++;
          continue;
        }

        const cur = existingMap.get(analyzed.externalId);
        let notifyReminderId: number | null = null;
        let eventType: "NEW_MAIL" | "DATE_CHANGED" | null = null;

        if (!cur) {
          const checklistJson = JSON.stringify(analyzed.checklist ?? []);
          const inserted = (await sql`
            INSERT INTO reminders (
              user_id, source_type, source_id, external_id, title, task_category,
              sender, subject, source_sentence, deadline_millis, previous_deadline_millis,
              deadline_changed_at, has_time, custom_remind_at_millis,
              morning_reminder_enabled, followup_check_enabled, priority, score,
              confidence, needs_review, review_reason, is_cancelled, checklist_json, is_edited, status,
              is_unsure, source_deleted, created_at
            ) VALUES (
              ${acct.user_id}, 'EMAIL', ${acct.email}, ${analyzed.externalId}, ${analyzed.title}, ${analyzed.taskCategory},
              ${analyzed.sender}, ${analyzed.subject}, ${analyzed.sourceSentence}, ${analyzed.deadlineMillis}, 0,
              0, ${analyzed.hasTime}, 0,
              TRUE, TRUE, ${analyzed.priority}, ${analyzed.score},
              ${analyzed.confidence}, ${analyzed.needsReview}, ${analyzed.reviewReason}, ${analyzed.isCancelledSignal}, ${checklistJson}, FALSE, 'ACTIVE',
              ${analyzed.isUnsure}, ${analyzed.sourceDeleted}, ${now}
            )
            ON CONFLICT (user_id, source_type, source_id, external_id) DO NOTHING
            RETURNING id
          `) as Array<{ id: number }>;
          if (inserted.length > 0) {
            addedTotal++;
            if (analyzed.needsReview) {
              needsReviewCount++;
            } else {
              tasksCreated++;
              notifyReminderId = Number(inserted[0].id);
              eventType = "NEW_MAIL";
            }
          }
        } else if (cur.status === "ACTIVE" && !cur.is_edited) {
          const prev = Number(cur.deadline_millis);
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
              WHERE id = ${cur.id} AND user_id = ${acct.user_id}
            `;
            dateChangesTotal++;
            notifyReminderId = Number(cur.id);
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

      const durMs = Math.max(0, Math.round(performance.now() - startMs));
      if (messages.length > 0) {
        await sql`
          INSERT INTO sync_runs (user_id, account_email, scanned, filtered, needs_review, tasks_created, duration_ms, error_code, created_at)
          VALUES (${acct.user_id}, ${acct.email}, ${messages.length}, ${filtered}, ${needsReviewCount}, ${tasksCreated}, ${durMs}, '', ${now})
        `;
      }

      if (nextHistoryId) {
        await sql`
          UPDATE google_accounts
          SET history_id = ${nextHistoryId}, last_sync_millis = ${now}
          WHERE id = ${acct.id} AND user_id = ${acct.user_id}
        `;
      } else {
        await sql`
          UPDATE google_accounts
          SET last_sync_millis = ${now}
          WHERE id = ${acct.id} AND user_id = ${acct.user_id}
        `;
      }
    } catch {
      failedAccounts++;
      const durMs = Math.max(0, Math.round(performance.now() - startMs));
      await sql`
        INSERT INTO sync_runs (user_id, account_email, scanned, filtered, needs_review, tasks_created, duration_ms, error_code, created_at)
        VALUES (${acct.user_id}, ${acct.email}, 0, 0, 0, 0, ${durMs}, 'cron_sync_failed', ${Date.now()})
      `.catch(() => undefined);
    }
  }

  return jsonNoStore({
    ok: true,
    syncedAccounts,
    scannedTotal,
    addedTotal,
    dateChangesTotal,
    failedAccounts
  });
}

export async function POST(request: NextRequest) {
  return handleCronSync(request);
}

export async function GET(request: NextRequest) {
  return handleCronSync(request);
}
