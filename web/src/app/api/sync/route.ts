import { metric } from "@vercel/functions";
import { NextRequest } from "next/server";
import { analyzeEmailMessage } from "@/lib/analyzer";
import { authenticateRequest } from "@/lib/auth";
import { clampTzOffset, extractSenderKey, getCategoryGroup, shouldKeepActiveReminder } from "@/lib/categories";
import { buildTokenAad, decryptToken, encryptToken } from "@/lib/crypto";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import {
  fetchGmailAttachmentBytes,
  fetchGmailHistoryAddedMessages,
  fetchGmailPageSmart,
  getGmailProfileHistoryId,
  GMAIL_ALL_MAIL_QUERY,
  GMAIL_INITIAL_SYNC_QUERY,
  refreshGoogleAccessToken
} from "@/lib/gmail";
import { extractTextFromPdfBuffer, isCancellationText } from "@/lib/smart_extract";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";
import { isValidTimeZone, normalizeTimeZone } from "@/lib/timezone";

const SAFE_PAGE_TOKEN = /^[a-zA-Z0-9_-]{1,256}$/;
const ONE_HOUR_MS = 60 * 60 * 1000;

function classifyError(error: unknown): string {
  const msg = error instanceof Error ? error.message : "";
  if (msg.includes("GMAIL_HTTP_403_API_DISABLED")) return "gmail_api_disabled";
  if (msg.includes("GMAIL_HTTP_403_SCOPE_MISSING")) return "gmail_scope_missing";
  if (msg.includes("GMAIL_HTTP_403_DAILY_QUOTA")) return "gmail_daily_quota";
  if (msg.includes("GMAIL_HTTP_403")) return "gmail_api_forbidden";
  if (msg.includes("GMAIL_HTTP_401")) return "token_expired";
  if (msg.includes("GMAIL_HTTP_429")) return "rate_limited";
  if (msg.includes("TOKEN_REFRESH_FAILED")) return "token_refresh_failed";
  if (msg.includes("GOOGLE_CLIENT_")) return "server_config";
  return "sync_failed";
}

export async function POST(request: NextRequest) {
  const startedAt = performance.now();
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }

  const rl = checkRateLimit("sync", user.id, 45, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore(
      { error: "Rate limit exceeded", errorCode: "app_rate_limited", retryAfterSeconds: rl.retryAfterSeconds },
      { status: 429 }
    );
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  let body: {
    pageToken?: string;
    pendingHistoryId?: string | null;
    accountIndex?: number;
    pageSize?: number;
    tzOffset?: number;
    timezone?: string;
    accountEmail?: string;
    repairExisting?: boolean;
    scanAll?: boolean;
  } = {};
  try {
    const text = await request.text();
    if (text.trim()) {
      body = JSON.parse(text) as typeof body;
    }
  } catch {
    return jsonNoStore({ error: "Invalid JSON payload", errorCode: "sync_failed" }, { status: 400 });
  }

  const tzOffset = clampTzOffset(body.tzOffset);
  const requestedTimeZone = isValidTimeZone(body.timezone) ? body.timezone.trim() : null;
  const repairExisting = Boolean(body.repairExisting);
  const onlyAccountEmail = typeof body.accountEmail === "string" ? body.accountEmail.trim().toLowerCase() : "";

  const requestedPageToken =
    typeof body.pageToken === "string" && SAFE_PAGE_TOKEN.test(body.pageToken.trim())
      ? body.pageToken.trim()
      : null;
  const incomingPendingHistoryId =
    typeof body.pendingHistoryId === "string" && /^\d{1,32}$/.test(body.pendingHistoryId.trim())
      ? body.pendingHistoryId.trim()
      : null;
  const scanAll = Boolean(body.scanAll);
  const pageSize = Math.min(50, Math.max(10, Math.trunc(Number(body.pageSize ?? 25) || 25)));

  try {
    const sql = getSql();
    await ensureSchemaUpgrades();

    // Persist the user's IANA timezone (e.g. Asia/Kolkata) so scheduled/alert routes use it accurately.
    let userTimeZone = normalizeTimeZone(requestedTimeZone, tzOffset);
    if (requestedTimeZone) {
      await sql`UPDATE users SET timezone = ${requestedTimeZone}, updated_at = ${Date.now()} WHERE id = ${user.id}`;
      userTimeZone = requestedTimeZone;
    } else {
      const tzRows = (await sql`SELECT timezone FROM users WHERE id = ${user.id} LIMIT 1`) as Array<{ timezone?: string }>;
      if (isValidTimeZone(tzRows[0]?.timezone)) {
        userTimeZone = tzRows[0]!.timezone!;
      }
    }

    const senderRuleMap = new Map<string, "MUTE" | "IMPORTANT" | "REJECT_TRACK">();
    try {
      const rules = (await sql`
        SELECT sender_key, rule FROM sender_rules WHERE user_id = ${user.id}
      `) as Array<{ sender_key: string; rule: string }>;
      for (const r of rules) {
        if (r.rule === "MUTE" || r.rule === "IMPORTANT" || r.rule === "REJECT_TRACK") {
          senderRuleMap.set(String(r.sender_key).toLowerCase(), r.rule);
        }
      }
    } catch {
      // Proceed cleanly if sender_rules cannot be read yet.
    }

    const allAccounts = (await sql`
      SELECT id, email, refresh_token_encrypted, history_id
      FROM google_accounts
      WHERE user_id = ${user.id} AND enabled = TRUE
      ORDER BY id ASC
    `) as Array<{ id: number; email: string; refresh_token_encrypted: string | null; history_id: string | null }>;

    const accounts = onlyAccountEmail
      ? allAccounts.filter((a) => a.email.toLowerCase() === onlyAccountEmail)
      : allAccounts;

    if (accounts.length === 0) {
      return jsonNoStore({
        ok: false,
        scanned: 0,
        matched: 0,
        added: 0,
        updated: 0,
        dateChanges: 0,
        needsReviewCount: 0,
        hasMore: false,
        nextPageToken: null,
        nextAccountIndex: 0,
        estimatedTotal: 0,
        errorCode: "no_connected_account",
        failedAccounts: []
      });
    }

    const startIdx = Math.max(0, Math.trunc(Number(body.accountIndex ?? 0) || 0));
    if (startIdx >= accounts.length) {
      return jsonNoStore({
        ok: true,
        scanned: 0,
        matched: 0,
        added: 0,
        updated: 0,
        dateChanges: 0,
        needsReviewCount: 0,
        hasMore: false,
        nextPageToken: null,
        nextAccountIndex: accounts.length,
        estimatedTotal: 0,
        failedAccounts: [],
        errorCode: null
      });
    }

    const account = accounts[startIdx];
    const failedAccounts: string[] = [];
    const errorCodes: string[] = [];
    let scanned = 0;
    let added = 0;
    let updated = 0;
    let dateChanges = 0;
    let needsReviewCount = 0;
    let matched = 0;
    let estimatedTotal = 0;
    let nextPageToken: string | null = null;
    let nextAccountIndex = startIdx + 1;
    let pendingHistoryId: string | null = incomingPendingHistoryId;
    let usedIncremental = false;

    if (!account.refresh_token_encrypted) {
      await sql`UPDATE google_accounts SET needs_reconnect = TRUE WHERE id = ${account.id} AND user_id = ${user.id}`;
      failedAccounts.push(account.email);
      errorCodes.push("missing_refresh_token");
    } else {
      try {
        const aad = buildTokenAad(user.id, account.email);
        const { plaintext: refreshToken, needsReencrypt } = decryptToken(account.refresh_token_encrypted, aad);

        if (needsReencrypt) {
          const upgraded = encryptToken(refreshToken, aad);
          await sql`
            UPDATE google_accounts
            SET refresh_token_encrypted = ${upgraded}
            WHERE id = ${account.id} AND user_id = ${user.id}
          `;
        }

        const accessToken = await refreshGoogleAccessToken(refreshToken);
        const now = Date.now();
        let pageMessages = [] as Awaited<ReturnType<typeof fetchGmailPageSmart>>["messages"];

        // Fast path: fetch only changes via Gmail History API when history_id is known.
        if (!repairExisting && !scanAll && !requestedPageToken && account.history_id?.trim()) {
          try {
            const delta = await fetchGmailHistoryAddedMessages(accessToken, account.history_id.trim());
            if (!delta.expired) {
              usedIncremental = true;
              pageMessages = delta.messages;
              scanned = delta.messages.length;
              estimatedTotal = delta.messages.length;
              nextPageToken = null;
              pendingHistoryId = delta.latestHistoryId || account.history_id.trim();
            }
          } catch {
            usedIncremental = false;
          }
        }

        if (!usedIncremental) {
          // Capture Gmail's current historyId before page 1 so emails arriving mid-scan are never missed.
          if (!requestedPageToken && !pendingHistoryId) {
            pendingHistoryId = await getGmailProfileHistoryId(accessToken);
          }
          const page = await fetchGmailPageSmart(accessToken, {
            query: repairExisting || scanAll ? GMAIL_ALL_MAIL_QUERY : GMAIL_INITIAL_SYNC_QUERY,
            pageToken: requestedPageToken,
            maxResults: pageSize
          });
          pageMessages = page.messages;
          scanned = page.messages.length;
          estimatedTotal = page.resultSizeEstimate;
          nextPageToken = page.nextPageToken;
          if (nextPageToken) {
            nextAccountIndex = startIdx;
          }
        }

        // Batch-load all existing reminders for this page in ONE query instead of N round-trips.
        const pageExternalIds = Array.from(new Set(pageMessages.map((m) => m.externalId).filter(Boolean)));
        const existingMap = new Map<string, {
          id: number;
          status: string;
          deadline_millis: number;
          has_time: boolean;
          is_edited: boolean;
          source_deleted: boolean;
          needs_review: boolean;
          task_category: string;
          previous_deadline_millis: number;
        }>();
        if (pageExternalIds.length > 0) {
          const existingRows = (await sql`
            SELECT id, external_id, status, deadline_millis, has_time, is_edited, source_deleted, needs_review, task_category, previous_deadline_millis
            FROM reminders
            WHERE user_id = ${user.id}
              AND source_type = 'EMAIL'
              AND source_id = ${account.email}
              AND external_id = ANY(${pageExternalIds})
          `) as Array<{
            id: number;
            external_id: string;
            status: string;
            deadline_millis: number;
            has_time: boolean;
            is_edited: boolean;
            source_deleted: boolean;
            needs_review: boolean;
            task_category: string;
            previous_deadline_millis: number;
          }>;
          for (const row of existingRows) {
            existingMap.set(row.external_id, row);
          }
        }

        for (const msg of pageMessages) {
          const senderKey = extractSenderKey(msg.sender);
          const matchedRule =
            senderRuleMap.get(senderKey) ??
            senderRuleMap.get(senderKey.split("@")[1] ?? "") ??
            null;
          let effectiveBody = msg.body;
          const pdfs = msg.pdfAttachments ?? [];
          const looksLikeCircular =
            pdfs.length > 0 &&
            /\b(circular|notice|schedule|timetable|guidelines|attached|attachment|pdf|exam|deadline|submission)\b/i.test(
              `${msg.subject} ${msg.body.slice(0, 400)}`
            );

          let analyzed = analyzeEmailMessage(
            { ...msg, body: effectiveBody, senderRule: matchedRule },
            { timeZone: userTimeZone, tzOffsetMinutes: tzOffset, nowMillis: now }
          );

          // In-memory PDF date extraction for circulars/notices when body lacks a clear date.
          // Raw PDF bytes and full PDF text are never stored or logged.
          if (looksLikeCircular && (!analyzed || analyzed.needsReview)) {
            for (const pdf of pdfs.slice(0, 2)) {
              const bytes = await fetchGmailAttachmentBytes(accessToken, msg.messageId, pdf.attachmentId);
              if (!bytes) continue;
              const pdfText = extractTextFromPdfBuffer(bytes);
              if (pdfText.length > 10) {
                effectiveBody = `${effectiveBody}\n${pdfText}`.slice(0, 24_000);
              }
            }
            analyzed = analyzeEmailMessage(
              { ...msg, body: effectiveBody, senderRule: matchedRule },
              { timeZone: userTimeZone, tzOffsetMinutes: tzOffset, nowMillis: now }
            );
          }

          // Detect same-thread cancellation replies even when no new deadline date appears.
          if (isCancellationText(`${msg.subject} ${msg.body.slice(0, 600)}`)) {
            await sql`
              UPDATE reminders
              SET is_cancelled = TRUE,
                  deadline_changed_at = ${now},
                  notified_main_at = 0,
                  notified_followup_at = 0
              WHERE user_id = ${user.id}
                AND source_type = 'EMAIL'
                AND source_id = ${account.email}
                AND external_id = ${msg.externalId}
                AND status = 'ACTIVE'
            `;
            continue;
          }

          if (!analyzed) {
            if (repairExisting) {
              await sql`
                UPDATE reminders
                SET status = 'DISMISSED', needs_review = FALSE
                WHERE user_id = ${user.id}
                  AND source_type = 'EMAIL'
                  AND source_id = ${account.email}
                  AND external_id = ${msg.externalId}
                  AND status = 'ACTIVE'
                  AND COALESCE(is_edited, FALSE) = FALSE
              `;
            }
            continue;
          }

          const group = getCategoryGroup(analyzed.taskCategory, analyzed.title, analyzed.subject, analyzed.sourceSentence);
          if (!shouldKeepActiveReminder(group, analyzed.deadlineMillis, now, tzOffset, userTimeZone)) {
            continue;
          }
          matched++;

          const existingRow = existingMap.get(analyzed.externalId);
          const existing = existingRow ? [existingRow] : [];

          if (existing.length === 0) {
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
                ${user.id}, 'EMAIL', ${account.email}, ${analyzed.externalId}, ${analyzed.title}, ${analyzed.taskCategory},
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
              added++;
              if (analyzed.needsReview) needsReviewCount++;
            }
          } else {
            const cur = existing[0];
            if (cur.source_deleted !== analyzed.sourceDeleted) {
              await sql`
                UPDATE reminders
                SET source_deleted = ${analyzed.sourceDeleted}
                WHERE id = ${cur.id} AND user_id = ${user.id}
              `;
            }

            // Never overwrite hand-edited, completed, or dismissed reminders.
            if (cur.status !== "ACTIVE" || cur.is_edited) {
              continue;
            }

            const prevDeadline = Number(cur.deadline_millis);
            const deadlineDelta = Math.abs(analyzed.deadlineMillis - prevDeadline);
            const significantChange = deadlineDelta > ONE_HOUR_MS;
            const shouldRepair =
              repairExisting ||
              Boolean(cur.has_time) !== analyzed.hasTime ||
              cur.task_category !== analyzed.taskCategory ||
              Boolean(cur.needs_review) !== analyzed.needsReview;

            if (significantChange && analyzed.isDeadlineChangeSignal) {
              await sql`
                UPDATE reminders
                SET
                  previous_deadline_millis = ${prevDeadline},
                  deadline_changed_at = ${now},
                  deadline_millis = ${analyzed.deadlineMillis},
                  has_time = ${analyzed.hasTime},
                  task_category = ${analyzed.taskCategory},
                  source_sentence = ${analyzed.sourceSentence},
                  priority = ${analyzed.priority},
                  score = ${analyzed.score},
                  confidence = ${analyzed.confidence},
                  needs_review = ${analyzed.needsReview},
                  review_reason = ${analyzed.reviewReason},
                  is_unsure = ${analyzed.isUnsure},
                  notified_main_at = 0,
                  notified_followup_at = 0
                WHERE id = ${cur.id} AND user_id = ${user.id}
              `;
              dateChanges++;
              updated++;
            } else if (shouldRepair) {
              // Safely repair unedited reminders (e.g., old UTC-shifted 10:30 PM rows or misclassified categories).
              await sql`
                UPDATE reminders
                SET
                  deadline_millis = ${analyzed.deadlineMillis},
                  has_time = ${analyzed.hasTime},
                  task_category = ${analyzed.taskCategory},
                  source_sentence = ${analyzed.sourceSentence},
                  priority = ${analyzed.priority},
                  score = ${analyzed.score},
                  confidence = ${analyzed.confidence},
                  needs_review = ${analyzed.needsReview},
                  review_reason = ${analyzed.reviewReason},
                  is_unsure = ${analyzed.isUnsure}
                WHERE id = ${cur.id} AND user_id = ${user.id}
              `;
              updated++;
            }
          }
        }

        // Record real per-sync counts + duration for Insights & performance monitoring (no mail content).
        const runDurationMs = Math.max(0, Math.round(performance.now() - startedAt));
        if (scanned > 0) {
          const filteredCount = Math.max(0, scanned - matched);
          const createdTasksCount = Math.max(0, added - needsReviewCount);
          await sql`
            INSERT INTO sync_runs (user_id, account_email, scanned, filtered, needs_review, tasks_created, duration_ms, error_code, created_at)
            VALUES (${user.id}, ${account.email}, ${scanned}, ${filteredCount}, ${needsReviewCount}, ${createdTasksCount}, ${runDurationMs}, '', ${now})
          `;
        }

        // Only update last_sync_millis & history_id when ALL pages for this account finish,
        // so stopping halfway allows cleanly resuming/re-running auto-sync.
        if (!nextPageToken) {
          if (pendingHistoryId) {
            await sql`
              UPDATE google_accounts
              SET last_sync_millis = ${now}, history_id = ${pendingHistoryId}, needs_reconnect = FALSE
              WHERE id = ${account.id} AND user_id = ${user.id}
            `;
          } else {
            await sql`
              UPDATE google_accounts
              SET last_sync_millis = ${now}, needs_reconnect = FALSE
              WHERE id = ${account.id} AND user_id = ${user.id}
            `;
          }
        } else {
          await sql`
            UPDATE google_accounts
            SET needs_reconnect = FALSE
            WHERE id = ${account.id} AND user_id = ${user.id}
          `;
        }
      } catch (err) {
        const code = classifyError(err);
        const failDurationMs = Math.max(0, Math.round(performance.now() - startedAt));
        await sql`
          INSERT INTO sync_runs (user_id, account_email, scanned, filtered, needs_review, tasks_created, duration_ms, error_code, created_at)
          VALUES (${user.id}, ${account.email}, ${scanned}, 0, 0, 0, ${failDurationMs}, ${code}, ${Date.now()})
        `.catch(() => undefined);
        const isAuthFailure =
          code === "token_expired" ||
          code === "token_refresh_failed" ||
          code === "gmail_scope_missing" ||
          code === "gmail_api_forbidden";
        if (isAuthFailure) {
          await sql`UPDATE google_accounts SET needs_reconnect = TRUE WHERE id = ${account.id} AND user_id = ${user.id}`;
        }
        failedAccounts.push(account.email);
        errorCodes.push(code);
        if (code === "rate_limited" || code === "gmail_daily_quota") {
          nextPageToken = requestedPageToken;
          nextAccountIndex = startIdx;
        } else {
          nextPageToken = null;
        }
      }
    }

    const hasMore = Boolean(nextPageToken) || nextAccountIndex < accounts.length;
    const ok = failedAccounts.length === 0 || hasMore;
    metric("mailmind.sync.runs", 1, { outcome: failedAccounts.length ? "partial" : "success" });
    return jsonNoStore({
      ok,
      accountEmail: account.email,
      timeZone: userTimeZone,
      scanned,
      matched,
      added,
      updated,
      dateChanges,
      needsReviewCount,
      estimatedTotal,
      nextPageToken,
      pendingHistoryId: nextPageToken ? pendingHistoryId : null,
      nextAccountIndex,
      hasMore,
      incremental: usedIncremental,
      failedAccounts,
      errorCode: errorCodes[0] ?? null
    });
  } catch {
    metric("mailmind.sync.runs", 1, { outcome: "error" });
    return jsonNoStore({ error: "Sync failed", errorCode: "sync_failed" }, { status: 500 });
  } finally {
    metric("mailmind.sync.duration_ms", performance.now() - startedAt);
  }
}
