import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { clampTzOffset, getCategoryGroup, shiftedDate, shouldKeepActiveReminder, toYmdWithOffset } from "@/lib/categories";
import { getSql } from "@/lib/db";
import { jsonNoStore } from "@/lib/security";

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
  const selectedAccount = (request.nextUrl.searchParams.get("account") ?? "").trim().toLowerCase();
  const isPrimaryAccount = !selectedAccount || selectedAccount === user.email.toLowerCase();

  const rawRange = request.nextUrl.searchParams.get("range") ?? "day";
  const range: "day" | "month" | "year" = rawRange === "month" || rawRange === "year" ? rawRange : "day";
  const today = toYmdWithOffset(Date.now(), tzOffset);
  const rawValue = request.nextUrl.searchParams.get("value") ?? "";
  const value =
    range === "month"
      ? (/^\d{4}-\d{2}$/.test(rawValue) ? rawValue : today.slice(0, 7))
      : range === "year"
        ? (/^\d{4}$/.test(rawValue) ? rawValue : today.slice(0, 4))
        : (/^\d{4}-\d{2}-\d{2}$/.test(rawValue) ? rawValue : today);

  const now = Date.now();
  const sql = getSql();
  const rows = (await sql`
    SELECT id, title, task_category, status, deadline_millis, completed_at_millis, source_type, source_id
    FROM reminders
    WHERE user_id = ${user.id} AND status != 'DISMISSED'
    ORDER BY deadline_millis ASC
  `) as Array<{
    id: number;
    title: string;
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

  // Include a DONE task in the period when EITHER it was completed in that period OR its deadline is in that period,
  // so clicking "Done" immediately increments the Work Done chart and appears inside the chart drawer.
  const tasks = accountRows
    .map((r) => {
      const deadlineMillis = Number(r.deadline_millis);
      const completedAtMillis = Number(r.completed_at_millis ?? 0);
      const group = getCategoryGroup(String(r.task_category), String(r.title));
      if (r.status === "ACTIVE" && !shouldKeepActiveReminder(group, deadlineMillis, now, tzOffset)) {
        return null;
      }
      const doneInPeriod =
        r.status === "DONE" &&
        completedAtMillis > 0 &&
        matchesPeriod(toYmdWithOffset(completedAtMillis, tzOffset), range, value);
      const dueInPeriod = matchesPeriod(toYmdWithOffset(deadlineMillis, tzOffset), range, value);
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
      { key: "billing", label: "Billing" },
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
        const day = shiftedDate(t.chartMillis, tzOffset).getUTCDate();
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
      const sub = tasks.filter((t) => shiftedDate(t.chartMillis, tzOffset).getUTCMonth() === monthIdx);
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
