import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { clampTzOffset } from "@/lib/categories";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import {
  computeInsights,
  type InsightsRange,
  type InsightTaskInput,
  type SyncRunInput
} from "@/lib/insights";
import { jsonNoStore } from "@/lib/security";
import { isValidTimeZone, normalizeTimeZone } from "@/lib/timezone";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }

  const rawRange = request.nextUrl.searchParams.get("range") ?? "month";
  const range: InsightsRange = rawRange === "week" || rawRange === "year" ? rawRange : "month";
  const tzOffset = clampTzOffset(request.nextUrl.searchParams.get("tzOffset"));
  const tzParam = request.nextUrl.searchParams.get("timezone");
  const accountFilter = (request.nextUrl.searchParams.get("account") ?? "").trim().toLowerCase();
  const isPrimary = !accountFilter || accountFilter === user.email.toLowerCase();

  await ensureSchemaUpgrades();
  const sql = getSql();

  let userTimeZone = normalizeTimeZone(tzParam, tzOffset);
  if (!isValidTimeZone(tzParam)) {
    const tzRows = (await sql`SELECT timezone FROM users WHERE id = ${user.id} LIMIT 1`) as Array<{ timezone?: string }>;
    if (isValidTimeZone(tzRows[0]?.timezone)) {
      userTimeZone = tzRows[0]!.timezone!;
    }
  }

  const taskRows = (await sql`
    SELECT id, title, task_category, subject, source_sentence, sender,
           source_type, source_id, deadline_millis, has_time, completed_at_millis,
           status, needs_review, is_cancelled, review_outcome, reviewed_at, created_at
    FROM reminders
    WHERE user_id = ${user.id}
  `) as Record<string, unknown>[];

  const filteredTasks: InsightTaskInput[] = taskRows
    .filter((r) => {
      if (!accountFilter) return true;
      const srcType = String(r.source_type ?? "");
      const srcId = String(r.source_id ?? "").toLowerCase();
      return srcType === "EMAIL" ? srcId === accountFilter : isPrimary;
    })
    .map((r) => ({
      id: Number(r.id),
      title: String(r.title ?? ""),
      taskCategory: String(r.task_category ?? "IMPORTANT_WORK"),
      subject: String(r.subject ?? ""),
      sourceSentence: String(r.source_sentence ?? ""),
      sender: String(r.sender ?? ""),
      sourceType: String(r.source_type ?? "EMAIL"),
      sourceId: String(r.source_id ?? ""),
      deadlineMillis: Number(r.deadline_millis ?? 0),
      hasTime: r.has_time === undefined ? true : Boolean(r.has_time),
      completedAtMillis: Number(r.completed_at_millis ?? 0),
      status: String(r.status ?? "ACTIVE"),
      needsReview: Boolean(r.needs_review ?? false),
      isCancelled: Boolean(r.is_cancelled ?? false),
      reviewOutcome: String(r.review_outcome ?? ""),
      reviewedAt: Number(r.reviewed_at ?? 0),
      createdAt: Number(r.created_at ?? 0)
    }));

  const runRows = (await sql`
    SELECT account_email, scanned, filtered, needs_review, tasks_created, created_at
    FROM sync_runs
    WHERE user_id = ${user.id}
    ORDER BY created_at DESC
    LIMIT 500
  `) as Record<string, unknown>[];

  const filteredRuns: SyncRunInput[] = runRows
    .filter((r) => !accountFilter || String(r.account_email ?? "").toLowerCase() === accountFilter)
    .map((r) => ({
      accountEmail: String(r.account_email ?? ""),
      scanned: Number(r.scanned ?? 0),
      filtered: Number(r.filtered ?? 0),
      needsReview: Number(r.needs_review ?? 0),
      tasksCreated: Number(r.tasks_created ?? 0),
      createdAt: Number(r.created_at ?? 0)
    }));

  const insights = computeInsights({
    tasks: filteredTasks,
    syncRuns: filteredRuns,
    range,
    nowMillis: Date.now(),
    timeZone: userTimeZone
  });

  return jsonNoStore(insights);
}
