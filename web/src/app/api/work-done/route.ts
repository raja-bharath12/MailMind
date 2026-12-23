import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import {
  clampTzOffset,
  getCategoryGroup,
  getDayPartsCompat,
  shouldKeepActiveReminder,
  toYmdWithOffset
} from "@/lib/categories";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import { jsonNoStore } from "@/lib/security";
import { isValidTimeZone, normalizeTimeZone } from "@/lib/timezone";

function matchesPeriod(ymd: string, range: "day" | "month" | "year", value: string): boolean {
  if (range === "month") return ymd.slice(0, 7) === value;
  if (range === "year") return ymd.slice(0, 4) === value;
  return ymd === value;
}

export async function GET(request: NextRequest) {
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }

  const tzOffset = clampTzOffset(request.nextUrl.searchParams.get("tzOffset"));
  const tzParam = request.nextUrl.searchParams.get("timezone");
  const selectedAccount = (request.nextUrl.searchParams.get("account") ?? "").trim().toLowerCase();
  const isPrimaryAccount = !selectedAccount || selectedAccount === user.email.toLowerCase();

  const sql = getSql();
  await ensureSchemaUpgrades();

  let userTimeZone = normalizeTimeZone(tzParam, tzOffset);
  if (!isValidTimeZone(tzParam)) {
    const tzRows = (await sql`SELECT timezone FROM users WHERE id = ${user.id} LIMIT 1`) as Array<{ timezone?: string }>;
    if (isValidTimeZone(tzRows[0]?.timezone)) {
      userTimeZone = tzRows[0]!.timezone!;
    }
  }

  const rawRange = request.nextUrl.searchParams.get("range") ?? "day";
  const range: "day" | "month" | "year" = rawRange === "month" || rawRange === "year" ? rawRange : "day";
  const today = toYmdWithOffset(Date.now(), tzOffset, userTimeZone);
  const rawValue = request.nextUrl.searchParams.get("value") ?? "";
  const value =
    range === "month"
      ? (/^\d{4}-\d{2}$/.test(rawValue) ? rawValue : today.slice(0, 7))
      : range === "year"
        ? (/^\d{4}$/.test(rawValue) ? rawValue : today.slice(0, 4))
        : (/^\d{4}-\d{2}-\d{2}$/.test(rawValue) ? rawValue : today);

  const now = Date.now();
  const rows = (await sql`
    SELECT id, title, subject, source_sentence, task_category, status, deadline_millis, completed_at_millis, source_type, source_id, needs_review
    FROM reminders
    WHERE user_id = ${user.id}
      AND status != 'DISMISSED'
      AND COALESCE(needs_review, FALSE) = FALSE
    ORDER BY deadline_millis ASC
  `) as Array<{
    id: number;
    title: string;
    subject: string;
    source_sentence: string;
    task_category: string;
    status: string;
    deadline_millis: number;
    completed_at_millis: number;
    source_type: string;
    source_id: string;
  }>;

  const accountRows = selectedAccount
    ? rows.filter((r) =>
        r.source_type === "EMAIL"
          ? r.source_id.toLowerCase() === selectedAccount
          : isPrimaryAccount
      )
    : rows;

  const allCompletedTotal = accountRows.filter((r) => r.status === "DONE").length;

  const tasks = accountRows
    .map((r) => {
      const deadlineMillis = Number(r.deadline_millis);
      const completedAtMillis = Number(r.completed_at_millis ?? 0);
      // Include subject & source_sentence so chart buckets match schedule tabs identically.
      const group = getCategoryGroup(
        String(r.task_category),
        String(r.title),
        String(r.subject ?? ""),
        String(r.source_sentence ?? "")
      );
      if (r.status === "ACTIVE" && !shouldKeepActiveReminder(group, deadlineMillis, now, tzOffset, userTimeZone)) {
        return null;
      }
      const doneInPeriod =
        r.status === "DONE" &&
        completedAtMillis > 0 &&
        matchesPeriod(toYmdWithOffset(completedAtMillis, tzOffset, userTimeZone), range, value);
      const dueInPeriod = matchesPeriod(toYmdWithOffset(deadlineMillis, tzOffset, userTimeZone), range, value);
      const included = r.status === "DONE" ? doneInPeriod || dueInPeriod : dueInPeriod;
      if (!included) return null;
      const chartMillis = r.status === "DONE" && doneInPeriod ? completedAtMillis : deadlineMillis;
      return {
        id: Number(r.id),
        title: String(r.title),
        taskCategory: String(r.task_category),
        group,
        status: String(r.status),
        deadlineMillis,
        completedAtMillis,
        chartMillis
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const total = tasks.length;
  const completed = tasks.filter((t) => t.status === "DONE").length;
  const overdue = tasks.filter((t) => t.status === "ACTIVE" && t.deadlineMillis < now).length;
  const pending = total - completed - overdue;
  const pct = total > 0 ? Math.round((completed / total) * 100) : 0;

  let buckets: Array<{ label: string; completed: number; pending: number; overdue: number }> = [];
  if (range === "day") {
    const groups: Array<{ key: "work" | "billing" | "security" | "other"; label: string }> = [
      { key: "work", label: "Work" },
      { key: "billing", label: "Bills" },
      { key: "security", label: "Sec" },
      { key: "other", label: "Other" }
    ];
    buckets = groups.map((g) => {
      const sub = tasks.filter((t) => t.group === g.key);
      return {
        label: g.label,
        completed: sub.filter((t) => t.status === "DONE").length,
        pending: sub.filter((t) => t.status === "ACTIVE" && t.deadlineMillis >= now).length,
        overdue: sub.filter((t) => t.status === "ACTIVE" && t.deadlineMillis < now).length
      };
    });
  } else if (range === "month") {
    buckets = ["W1", "W2", "W3", "W4", "W5"].map((label, idx) => {
      const sub = tasks.filter((t) => {
        const { day } = getDayPartsCompat(t.chartMillis, tzOffset, userTimeZone);
        return Math.min(4, Math.floor((day - 1) / 7)) === idx;
      });
      return {
        label,
        completed: sub.filter((t) => t.status === "DONE").length,
        pending: sub.filter((t) => t.status === "ACTIVE" && t.deadlineMillis >= now).length,
        overdue: sub.filter((t) => t.status === "ACTIVE" && t.deadlineMillis < now).length
      };
    });
  } else {
    const letters = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
    buckets = letters.map((label, monthIdx) => {
      const sub = tasks.filter((t) => getDayPartsCompat(t.chartMillis, tzOffset, userTimeZone).monthIndex === monthIdx);
      return {
        label,
        completed: sub.filter((t) => t.status === "DONE").length,
        pending: sub.filter((t) => t.status === "ACTIVE" && t.deadlineMillis >= now).length,
        overdue: sub.filter((t) => t.status === "ACTIVE" && t.deadlineMillis < now).length
      };
    });
  }

  return jsonNoStore({
    range,
    value,
    total,
    completed,
    pending,
    overdue,
    pct,
    allCompletedTotal,
    buckets,
    tasks: tasks.map((t) => ({
      id: t.id,
      title: t.title,
      taskCategory: t.taskCategory,
      status: t.status,
      deadlineMillis: t.deadlineMillis,
      completedAtMillis: t.completedAtMillis
    }))
  });
}
