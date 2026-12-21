import { metric } from "@vercel/functions";
import { NextRequest } from "next/server";
import { analyzeEmailMessage } from "@/lib/analyzer";
import { authenticateRequest } from "@/lib/auth";
import { clampTzOffset, extractSenderKey, getCategoryGroup, shouldKeepActiveReminder } from "@/lib/categories";
import { buildTokenAad, decryptToken, encryptToken } from "@/lib/crypto";
import { ensureSenderRulesTable, getSql } from "@/lib/db";
import { fetchGmailPage, GMAIL_ALL_MAIL_QUERY, refreshGoogleAccessToken } from "@/lib/gmail";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";

const SAFE_PAGE_TOKEN = /^[a-zA-Z0-9_-]{1,256}$/;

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

  // Allow paginated full-inbox sync loops (50 emails per call).
  const rl = checkRateLimit("sync", user.id, 45, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore(
      { error: "Rate limit exceeded", errorCode: "app_rate_limited", retryAfterSeconds: rl.retryAfterSeconds },
      { status: 429 }
    );
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  let body: { pageToken?: string; accountIndex?: number; pageSize?: number; tzOffset?: number; accountEmail?: string } = {};
  try {
    const text = await request.text();
    if (text.trim()) {
      body = JSON.parse(text) as typeof body;
    }
  } catch {
    return jsonNoStore({ error: "Invalid JSON payload", errorCode: "sync_failed" }, { status: 400 });
  }

  const tzOffset = clampTzOffset(body.tzOffset);
  const onlyAccountEmail = typeof body.accountEmail === "string" ? body.accountEmail.trim().toLowerCase() : "";

  const requestedPageToken =
    typeof body.pageToken === "string" && SAFE_PAGE_TOKEN.test(body.pageToken.trim())
      ? body.pageToken.trim()
      : null;
  const pageSize = Math.min(50, Math.max(10, Math.trunc(Number(body.pageSize ?? 25) || 25)));

  try {
    const sql = getSql();
    const senderRuleMap = new Map<string, "MUTE" | "IMPORTANT">();
    try {
      await ensureSenderRulesTable();
      const rules = (await sql`
        SELECT sender_key, rule FROM sender_rules WHERE user_id = ${user.id}
      `) as Array<{ sender_key: string; rule: string }>;
      for (const r of rules) {
        if (r.rule === "MUTE" || r.rule === "IMPORTANT") {
          senderRuleMap.set(String(r.sender_key).toLowerCase(), r.rule);
        }
      }
    } catch {
      // Proceed cleanly if sender_rules cannot be initialized yet.
    }

    const allAccounts = (await sql`
      SELECT id, email, refresh_token_encrypted
      FROM google_accounts
      WHERE user_id = ${user.id} AND enabled = TRUE
      ORDER BY id ASC
    `) as Array<{ id: number; email: string; refresh_token_encrypted: string | null }>;

    const accounts = onlyAccountEmail
      ? allAccounts.filter((a) => a.email.toLowerCase() === onlyAccountEmail)
      : allAccounts;

    if (accounts.length === 0) {
      return jsonNoStore({
        ok: false,
        scanned: 0,
        matched: 0,
        added: 0,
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
    let matched = 0;
    let estimatedTotal = 0;
    let nextPageToken: string | null = null;
    let nextAccountIndex = startIdx + 1;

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
        const page = await fetchGmailPage(accessToken, {
          query: GMAIL_ALL_MAIL_QUERY,
          pageToken: requestedPageToken,
          maxResults: pageSize,
          format: "full"
        });

        scanned = page.messages.length;
        estimatedTotal = page.resultSizeEstimate;
        nextPageToken = page.nextPageToken;
        if (nextPageToken) {
          nextAccountIndex = startIdx;
        }
        const now = Date.now();

        for (const msg of page.messages) {
          const senderKey = extractSenderKey(msg.sender);
          const matchedRule =
            senderRuleMap.get(senderKey) ??
            senderRuleMap.get(senderKey.split("@")[1] ?? "") ??
            null;
          const analyzed = analyzeEmailMessage({
            ...msg,
            senderRule: matchedRule
          });
          if (!analyzed) continue;

          // Keep Work/Other only for present & future dates; keep Billing & Security for past 7 days + present & future.
          const group = getCategoryGroup(analyzed.taskCategory, analyzed.title, analyzed.subject, analyzed.sourceSentence);
          if (!shouldKeepActiveReminder(group, analyzed.deadlineMillis, now, tzOffset)) {
            continue;
          }
          matched++;

          const existing = (await sql`
            SELECT id, source_deleted
            FROM reminders
            WHERE user_id = ${user.id}
              AND source_type = 'EMAIL'
              AND source_id = ${account.email}
              AND external_id = ${analyzed.externalId}
            LIMIT 1
          `) as Array<{ id: number; source_deleted: boolean }>;

          if (existing.length === 0) {
            const inserted = (await sql`
              INSERT INTO reminders (
                user_id, source_type, source_id, external_id, title, task_category,
                sender, subject, source_sentence, deadline_millis, custom_remind_at_millis,
                morning_reminder_enabled, followup_check_enabled, priority, score, status,
                is_unsure, source_deleted, created_at
              ) VALUES (
                ${user.id}, 'EMAIL', ${account.email}, ${analyzed.externalId}, ${analyzed.title}, ${analyzed.taskCategory},
                ${analyzed.sender}, ${analyzed.subject}, ${analyzed.sourceSentence}, ${analyzed.deadlineMillis}, 0,
                TRUE, TRUE, ${analyzed.priority}, ${analyzed.score}, 'ACTIVE',
                ${analyzed.isUnsure}, ${analyzed.sourceDeleted}, ${now}
              )
              ON CONFLICT (user_id, source_type, source_id, external_id) DO NOTHING
              RETURNING id
            `) as Array<{ id: number }>;
            if (inserted.length > 0) {
              added++;
            }
          } else if (existing[0].source_deleted !== analyzed.sourceDeleted) {
            await sql`
              UPDATE reminders
              SET source_deleted = ${analyzed.sourceDeleted}
              WHERE id = ${existing[0].id} AND user_id = ${user.id}
            `;
          }
        }

        // Update last_sync_millis as soon as we scan any page (and refresh once finished).
        await sql`
          UPDATE google_accounts
          SET last_sync_millis = ${now}, needs_reconnect = FALSE
          WHERE id = ${account.id} AND user_id = ${user.id}
        `;
      } catch (err) {
        const code = classifyError(err);
        // Never mark an account as needing reconnect for transient rate limits or server glitches.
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
        // Preserve cursor on transient rate limits so the client can resume right where it paused.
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
      scanned,
      matched,
      added,
      estimatedTotal,
      nextPageToken,
      nextAccountIndex,
      hasMore,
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
