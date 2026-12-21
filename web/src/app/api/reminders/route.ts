import { metric } from "@vercel/functions";
import crypto from "crypto";
import { NextRequest } from "next/server";
import { classifyTaskCategory, looksLikeOtp } from "@/lib/analyzer";
import { authenticateRequest } from "@/lib/auth";
import { clampTzOffset, getCategoryGroup, shouldKeepActiveReminder } from "@/lib/categories";
import { getSql } from "@/lib/db";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";
import type { Priority, ReminderDTO, TaskCategory } from "@/lib/types";

const ALLOWED_CATEGORIES = new Set<TaskCategory>([
  "ASSESSMENT",
  "INTERVIEW",
  "PAYMENT",
  "MEETING",
  "IMPORTANT_WORK"
]);
const ALLOWED_PRIORITIES = new Set<Priority>(["HIGH", "MEDIUM", "LOW"]);
const MIN_DEADLINE_MS = Date.UTC(2020, 0, 1);
const MAX_DEADLINE_MS = Date.UTC(2100, 0, 1);

function mapRow(row: Record<string, unknown>): ReminderDTO {
  return {
    id: Number(row.id),
    sourceType: String(row.source_type) as ReminderDTO["sourceType"],
    sourceId: String(row.source_id),
    externalId: String(row.external_id),
    title: String(row.title),
    taskCategory: String(row.task_category) as TaskCategory,
    sender: String(row.sender),
    subject: String(row.subject),
    sourceSentence: String(row.source_sentence),
    deadlineMillis: Number(row.deadline_millis),
    customRemindAtMillis: Number(row.custom_remind_at_millis),
    morningReminderEnabled: Boolean(row.morning_reminder_enabled),
    followupCheckEnabled: Boolean(row.followup_check_enabled),
    priority: String(row.priority) as Priority,
    score: Number(row.score),
    status: String(row.status) as ReminderDTO["status"],
    completedAtMillis: Number(row.completed_at_millis),
    notifiedMainAt: Number(row.notified_main_at),
    notifiedFollowupAt: Number(row.notified_followup_at),
    isUnsure: Boolean(row.is_unsure),
    sourceDeleted: Boolean(row.source_deleted),
    createdAt: Number(row.created_at)
  };
}

export async function GET(request: NextRequest) {
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }
  const tzOffset = clampTzOffset(request.nextUrl.searchParams.get("tzOffset"));
  const selectedAccount = (request.nextUrl.searchParams.get("account") ?? "").trim().toLowerCase();
  const isPrimaryAccount = !selectedAccount || selectedAccount === user.email.toLowerCase();
  const now = Date.now();
  const sql = getSql();
  const rows = (await sql`
    SELECT *
    FROM reminders
    WHERE user_id = ${user.id} AND status != 'DISMISSED'
    ORDER BY score DESC, deadline_millis ASC
  `) as Record<string, unknown>[];

  const reminders = rows
    .map(mapRow)
    .filter((r) => {
      if (selectedAccount) {
        if (r.sourceType === "EMAIL") {
          if (r.sourceId.toLowerCase() !== selectedAccount) return false;
        } else if (!isPrimaryAccount) {
          return false;
        }
      }
      if (r.status === "DONE") return true;
      const group = getCategoryGroup(r.taskCategory, r.title, r.subject, r.sourceSentence);
      return shouldKeepActiveReminder(group, r.deadlineMillis, now, tzOffset);
    });

  return jsonNoStore({ reminders });
}

export async function POST(request: NextRequest) {
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }

  const rl = checkRateLimit("reminders_create", user.id, 30, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  let body: {
    title?: string;
    sender?: string;
    sourceType?: "MANUAL" | "SMS";
    sourceId?: string;
    externalId?: string;
    sourceSentence?: string;
    taskCategory?: TaskCategory | "AUTO";
    deadlineMillis?: number;
    customRemindAtMillis?: number;
    morningReminderEnabled?: boolean;
    followupCheckEnabled?: boolean;
    priority?: Priority;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonNoStore({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const title = typeof body.title === "string" ? body.title.trim().slice(0, 120) : "";
  const note = typeof body.sourceSentence === "string" ? body.sourceSentence.trim().slice(0, 200) : "";
  const sender = typeof body.sender === "string" ? body.sender.trim().slice(0, 120) : "";
  const deadlineMillis = Number(body.deadlineMillis ?? 0);
  if (!title || !Number.isFinite(deadlineMillis) || deadlineMillis < MIN_DEADLINE_MS || deadlineMillis > MAX_DEADLINE_MS) {
    return jsonNoStore({ error: "Title and valid deadlineMillis are required" }, { status: 400 });
  }

  const customRemindAtMillis = Number(body.customRemindAtMillis ?? 0);
  if (!Number.isFinite(customRemindAtMillis) || customRemindAtMillis < 0 || customRemindAtMillis > MAX_DEADLINE_MS) {
    return jsonNoStore({ error: "Invalid customRemindAtMillis" }, { status: 400 });
  }

  // Never store OTP-like content, even when synced from an Android SMS build.
  if (looksLikeOtp(title) || looksLikeOtp(note) || looksLikeOtp(sender)) {
    metric("mailmind.reminders.created", 1, { outcome: "otp_blocked", sourceType: body.sourceType === "SMS" ? "SMS" : "MANUAL" });
    return jsonNoStore({ error: "OTP content is blocked for privacy" }, { status: 400 });
  }

  const sourceType = body.sourceType === "SMS" ? "SMS" : "MANUAL";
  const sourceId = (typeof body.sourceId === "string" && body.sourceId.trim()
    ? body.sourceId.trim()
    : sourceType === "SMS" ? "sim-1" : "manual"
  ).slice(0, 80);
  const externalId = (typeof body.externalId === "string" && body.externalId.trim()
    ? body.externalId.trim()
    : crypto.randomUUID()
  ).slice(0, 120);

  const taskCategory: TaskCategory =
    typeof body.taskCategory === "string" && ALLOWED_CATEGORIES.has(body.taskCategory as TaskCategory)
      ? (body.taskCategory as TaskCategory)
      : classifyTaskCategory(title, note);
  const priority: Priority =
    typeof body.priority === "string" && ALLOWED_PRIORITIES.has(body.priority as Priority)
      ? (body.priority as Priority)
      : "MEDIUM";
  const score = priority === "HIGH" ? 90 : priority === "MEDIUM" ? 60 : 30;
  const now = Date.now();

  const sql = getSql();
  const inserted = (await sql`
    INSERT INTO reminders (
      user_id, source_type, source_id, external_id, title, task_category,
      sender, subject, source_sentence, deadline_millis, custom_remind_at_millis,
      morning_reminder_enabled, followup_check_enabled, priority, score, status,
      is_unsure, source_deleted, created_at
    ) VALUES (
      ${user.id}, ${sourceType}, ${sourceId}, ${externalId}, ${title}, ${taskCategory},
      ${sender || (sourceType === "SMS" ? "SMS" : "Manual reminder")},
      '', ${note}, ${Math.trunc(deadlineMillis)}, ${Math.trunc(customRemindAtMillis)},
      ${body.morningReminderEnabled !== false}, ${body.followupCheckEnabled !== false},
      ${priority}, ${score}, 'ACTIVE', FALSE, FALSE, ${now}
    )
    ON CONFLICT (user_id, source_type, source_id, external_id) DO NOTHING
    RETURNING *
  `) as Record<string, unknown>[];

  metric("mailmind.reminders.created", 1, { outcome: "success", sourceType });
  if (inserted.length === 0) {
    return jsonNoStore({ ok: true, duplicate: true }, { status: 200 });
  }
  return jsonNoStore({ reminder: mapRow(inserted[0]) }, { status: 201 });
}
