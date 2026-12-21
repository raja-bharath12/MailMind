import { metric } from "@vercel/functions";
import { NextRequest, NextResponse } from "next/server";
import { analyzeEmailMessage } from "@/lib/analyzer";
import { authenticateRequest } from "@/lib/auth";
import { decryptToken } from "@/lib/crypto";
import { getSql } from "@/lib/db";
import { fetchRecentGmailMessages, refreshGoogleAccessToken } from "@/lib/gmail";

function classifyError(error: unknown): string {
  const msg = error instanceof Error ? error.message : "";
  if (msg.includes("GMAIL_HTTP_403")) return "gmail_api_forbidden";
  if (msg.includes("GMAIL_HTTP_401")) return "token_expired";
  if (msg.includes("GMAIL_HTTP_429")) return "rate_limited";
  if (msg.includes("TOKEN_REFRESH_FAILED")) return "token_refresh_failed";
  if (msg.includes("GOOGLE_CLIENT_")) return "server_config";
  return "sync_failed";
}

export async function POST(request: NextRequest) {
  const startedAt = performance.now();
  const user = await authenticateRequest(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const sql = getSql();
    const accounts = (await sql`
      SELECT id, email, refresh_token_encrypted
      FROM google_accounts
      WHERE user_id = ${user.id} AND enabled = TRUE
    `) as Array<{ id: number; email: string; refresh_token_encrypted: string | null }>;

    if (accounts.length === 0) {
      return NextResponse.json({
        ok: false,
        scanned: 0,
        added: 0,
        errorCode: "no_connected_account",
        failedAccounts: []
      });
    }

    let scanned = 0;
    let added = 0;
    let matched = 0;
    const failedAccounts: string[] = [];
    const errorCodes: string[] = [];

    for (const account of accounts) {
      if (!account.refresh_token_encrypted) {
        await sql`UPDATE google_accounts SET needs_reconnect = TRUE WHERE id = ${account.id}`;
        failedAccounts.push(account.email);
        errorCodes.push("missing_refresh_token");
        continue;
      }
      try {
        const refreshToken = decryptToken(account.refresh_token_encrypted);
        const accessToken = await refreshGoogleAccessToken(refreshToken);
        const messages = await fetchRecentGmailMessages(accessToken, 35);
        scanned += messages.length;
        const now = Date.now();

        for (const msg of messages) {
          const analyzed = analyzeEmailMessage(msg);
          if (!analyzed) continue;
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
            await sql`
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
            `;
            added++;
          } else if (existing[0].source_deleted !== analyzed.sourceDeleted) {
            await sql`UPDATE reminders SET source_deleted = ${analyzed.sourceDeleted} WHERE id = ${existing[0].id}`;
          }
        }

        await sql`
          UPDATE google_accounts
          SET last_sync_millis = ${now}, needs_reconnect = FALSE
          WHERE id = ${account.id}
        `;
      } catch (err) {
        const code = classifyError(err);
        await sql`UPDATE google_accounts SET needs_reconnect = TRUE WHERE id = ${account.id}`;
        failedAccounts.push(account.email);
        errorCodes.push(code);
      }
    }

    const ok = failedAccounts.length < accounts.length;
    metric("mailmind.sync.runs", 1, { outcome: failedAccounts.length ? "partial" : "success" });
    return NextResponse.json({
      ok,
      scanned,
      matched,
      added,
      failedAccounts,
      errorCode: errorCodes[0] ?? null
    });
  } catch {
    metric("mailmind.sync.runs", 1, { outcome: "error" });
    return NextResponse.json({ error: "Sync failed", errorCode: "sync_failed" }, { status: 500 });
  } finally {
    metric("mailmind.sync.duration_ms", performance.now() - startedAt);
  }
}
