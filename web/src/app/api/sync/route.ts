import { metric } from "@vercel/functions";
import { NextRequest, NextResponse } from "next/server";
import { analyzeEmailMessage } from "@/lib/analyzer";
import { authenticateRequest } from "@/lib/auth";
import { decryptToken } from "@/lib/crypto";
import { getSql } from "@/lib/db";
import { fetchRecentGmailMessages, refreshGoogleAccessToken } from "@/lib/gmail";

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

    let scanned = 0;
    let added = 0;
    const failedAccounts: string[] = [];

    for (const account of accounts) {
      if (!account.refresh_token_encrypted) {
        await sql`UPDATE google_accounts SET needs_reconnect = TRUE WHERE id = ${account.id}`;
        failedAccounts.push(account.email);
        continue;
      }
      try {
        const refreshToken = decryptToken(account.refresh_token_encrypted);
        const accessToken = await refreshGoogleAccessToken(refreshToken);
        const messages = await fetchRecentGmailMessages(accessToken, 25);
        scanned += messages.length;
        const now = Date.now();

        for (const msg of messages) {
          const analyzed = analyzeEmailMessage(msg);
          if (!analyzed) continue;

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
      } catch {
        await sql`UPDATE google_accounts SET needs_reconnect = TRUE WHERE id = ${account.id}`;
        failedAccounts.push(account.email);
      }
    }

    metric("mailmind.sync.runs", 1, { outcome: failedAccounts.length ? "partial" : "success" });
    return NextResponse.json({ ok: true, scanned, added, failedAccounts });
  } catch {
    metric("mailmind.sync.runs", 1, { outcome: "error" });
    return NextResponse.json({ error: "Sync failed. Confirm database and OAuth env vars are set." }, { status: 500 });
  } finally {
    metric("mailmind.sync.duration_ms", performance.now() - startedAt);
  }
}
