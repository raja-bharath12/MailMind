import { NextRequest } from "next/server";
import { categoryLabel } from "@/lib/analyzer";
import { authenticateRequest } from "@/lib/auth";
import { getSql } from "@/lib/db";
import { jsonNoStore } from "@/lib/security";
import type { TaskCategory } from "@/lib/types";

function toYmd(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export async function GET(request: NextRequest) {
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }
  const rawRange = request.nextUrl.searchParams.get("range") ?? "day";
  const range = rawRange === "month" || rawRange === "year" ? rawRange : "day";
  const today = toYmd(Date.now());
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
    SELECT id, title, task_category, status, deadline_millis
    FROM reminders
    WHERE user_id = ${user.id} AND status != 'DISMISSED'
    ORDER BY deadline_millis ASC
  `) as Array<{ id: number; title: string; task_category: string; status: string; deadline_millis: number }>;

  const tasks = rows.filter((r) => {
    const ymd = toYmd(Number(r.deadline_millis));
    if (range === "month") return ymd.slice(0, 7) === value;
    if (range === "year") return ymd.slice(0, 4) === value;
    return ymd === value;
  });

  const total = tasks.length;
  const completed = tasks.filter((t) => t.status === "DONE").length;
  const overdue = tasks.filter((t) => t.status === "ACTIVE" && Number(t.deadline_millis) < now).length;
  const pending = total - completed - overdue;
  const pct = total > 0 ? Math.round((completed / total) * 100) : 0;

  let buckets: Array<{ label: string; completed: number; pending: number; overdue: number }> = [];
  if (range === "day") {
    const cats: TaskCategory[] = ["ASSESSMENT", "INTERVIEW", "PAYMENT", "MEETING", "IMPORTANT_WORK"];
    buckets = cats.map((cat) => {
      const sub = tasks.filter((t) => t.task_category === cat);
      return {
        label: categoryLabel(cat).slice(0, 4),
        completed: sub.filter((t) => t.status === "DONE").length,
        pending: sub.filter((t) => t.status === "ACTIVE" && Number(t.deadline_millis) >= now).length,
        overdue: sub.filter((t) => t.status === "ACTIVE" && Number(t.deadline_millis) < now).length
      };
    });
  } else if (range === "month") {
    buckets = ["W1", "W2", "W3", "W4", "W5"].map((label, idx) => {
      const sub = tasks.filter((t) => Math.min(4, Math.floor((new Date(Number(t.deadline_millis)).getDate() - 1) / 7)) === idx);
      return {
        label,
        completed: sub.filter((t) => t.status === "DONE").length,
        pending: sub.filter((t) => t.status === "ACTIVE" && Number(t.deadline_millis) >= now).length,
        overdue: sub.filter((t) => t.status === "ACTIVE" && Number(t.deadline_millis) < now).length
      };
    });
  } else {
    const letters = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
    buckets = letters.map((label, monthIdx) => {
      const sub = tasks.filter((t) => new Date(Number(t.deadline_millis)).getMonth() === monthIdx);
      return {
        label,
        completed: sub.filter((t) => t.status === "DONE").length,
        pending: sub.filter((t) => t.status === "ACTIVE" && Number(t.deadline_millis) >= now).length,
        overdue: sub.filter((t) => t.status === "ACTIVE" && Number(t.deadline_millis) < now).length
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
    buckets,
    tasks: tasks.map((t) => ({
      id: Number(t.id),
      title: String(t.title),
      taskCategory: String(t.task_category),
      status: String(t.status),
      deadlineMillis: Number(t.deadline_millis)
    }))
  });
}
