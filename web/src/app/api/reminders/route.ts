import { metric } from "@vercel/functions";
import crypto from "crypto";
import { NextRequest } from "next/server";
import { classifyTaskCategory, looksLikeOtp } from "@/lib/analyzer";
import { authenticateRequest } from "@/lib/auth";
import {
  clampTzOffset,
  computeDynamicPriority,
  getCategoryGroup,
  shouldKeepActiveReminder
} from "@/lib/categories";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";
import { isValidTimeZone, normalizeTimeZone } from "@/lib/timezone";
import type { ChecklistItem, Priority, ReminderDTO, ReviewOutcome, TaskCategory } from "@/lib/types";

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

function mapRow(
  row: Record<string, unknown>,
  now: number,
  timeZone: string,
  tzOffset: number
): ReminderDTO {
  const deadlineMillis = Number(row.deadline_millis);
  const taskCategory = String(row.task_category) as TaskCategory;
  const isEdited = Boolean(row.is_edited);
  const status = String(row.status) as ReminderDTO["status"];

  // Dynamically recalculate urgency relative to "now" so priorities rise as the deadline nears.
  const basePriority = String(row.priority) as Priority;
  const baseScore = Number(row.score ?? 50);
  const dynamic =
    status === "ACTIVE" && !isEdited
      ? computeDynamicPriority(deadlineMillis, now, {
          taskCategory,
          baseBoost: Math.min(20, Math.max(0, Math.round((baseScore % 30) * 0.6))),
          timeZone,
          tzOffsetMinutes: tzOffset
        })
      : { priority: basePriority, score: baseScore };

  return {
    id: Number(row.id),
    sourceType: String(row.source_type) as ReminderDTO["sourceType"],
    sourceId: String(row.source_id),
    externalId: String(row.external_id),
    title: String(row.title),
    taskCategory,
    sender: String(row.sender),
    subject: String(row.subject),
    sourceSentence: String(row.source_sentence),
    deadlineMillis,
    previousDeadlineMillis: Number(row.previous_deadline_millis ?? 0),
    deadlineChangedAt: Number(row.deadline_changed_at ?? 0),
    hasTime: row.has_time === undefined ? true : Boolean(row.has_time),
    customRemindAtMillis: Number(row.custom_remind_at_millis),
    morningReminderEnabled: Boolean(row.morning_reminder_enabled),
    followupCheckEnabled: Boolean(row.followup_check_enabled),
    priority: dynamic.priority,
    score: dynamic.score,
    confidence: Number(row.confidence ?? 80),
    needsReview: Boolean(row.needs_review ?? false),
    reviewReason: String(row.review_reason ?? ""),
    reviewOutcome: String(row.review_outcome ?? "") as ReviewOutcome,
    reviewedAt: Number(row.reviewed_at ?? 0),
    isCancelled: Boolean(row.is_cancelled ?? false),
    checklist: parseChecklist(row.checklist_json),
    isEdited,
    status,
    completedAtMillis: Number(row.completed_at_millis),
    notifiedMainAt: Number(row.notified_main_at),
    notifiedFollowupAt: Number(row.notified_followup_at),
    isUnsure: Boolean(row.is_unsure),
    sourceDeleted: Boolean(row.source_deleted),
    createdAt: Number(row.created_at)
  };
}

function parseChecklist(raw: unknown): ChecklistItem[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is { label: string; url?: string } => Boolean(x && typeof x === "object" && typeof (x as { label?: unknown }).label === "string"))
      .slice(0, 6)
      .map((x) => ({
        label: x.label.slice(0, 120),
        ...(typeof x.url === "string" && x.url.startsWith("https://") ? { url: x.url } : {})
      }));
  } catch {
    return [];
  }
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
  const now = Date.now();
  const sql = getSql();
  await ensureSchemaUpgrades();

  let userTimeZone = normalizeTimeZone(tzParam, tzOffset);
  if (!isValidTimeZone(tzParam)) {
    const tzRows = (await sql`SELECT timezone FROM users WHERE id = ${user.id} LIMIT 1`) as Array<{ timezone?: string }>;
    if (isValidTimeZone(tzRows[0]?.timezone)) {
      userTimeZone = tzRows[0]!.timezone!;
    }
  }

  const rows = (await sql`
    SELECT *
    FROM reminders
    WHERE user_id = ${user.id} AND status != 'DISMISSED'
    ORDER BY deadline_millis ASC, score DESC
  `) as Record<string, unknown>[];

  const reminders = rows
    .map((row) => mapRow(row, now, userTimeZone, tzOffset))
    .filter((r) => {
      if (selectedAccount) {
        if (r.sourceType === "EMAIL") {
          if (r.sourceId.toLowerCase() !== selectedAccount) return false;
        } else if (!isPrimaryAccount) {
          return false;
        }
      }
      if (r.status === "DONE" || r.needsReview) return true;
      const group = getCategoryGroup(r.taskCategory, r.title, r.subject, r.sourceSentence);
      return shouldKeepActiveReminder(group, r.deadlineMillis, now, tzOffset, userTimeZone);
    });

  return jsonNoStore({ reminders, timeZone: userTimeZone });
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
    hasTime?: boolean;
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
  const hasTime = body.hasTime !== false;
  const now = Date.now();

  const sql = getSql();
  await ensureSchemaUpgrades();
  const inserted = (await sql`
    INSERT INTO reminders (
      user_id, source_type, source_id, external_id, title, task_category,
      sender, subject, source_sentence, deadline_millis, previous_deadline_millis,
      deadline_changed_at, has_time, custom_remind_at_millis,
      morning_reminder_enabled, followup_check_enabled, priority, score,
      confidence, needs_review, review_reason, is_edited, status,
      is_unsure, source_deleted, created_at
    ) VALUES (
      ${user.id}, ${sourceType}, ${sourceId}, ${externalId}, ${title}, ${taskCategory},
      ${sender || (sourceType === "SMS" ? "SMS" : "Manual reminder")},
      '', ${note}, ${Math.trunc(deadlineMillis)}, 0,
      0, ${hasTime}, ${Math.trunc(customRemindAtMillis)},
      ${body.morningReminderEnabled !== false}, ${body.followupCheckEnabled !== false},
      ${priority}, ${score}, 100, FALSE, '', TRUE, 'ACTIVE', FALSE, FALSE, ${now}
    )
    ON CONFLICT (user_id, source_type, source_id, external_id) DO NOTHING
    RETURNING *
  `) as Record<string, unknown>[];

  metric("mailmind.reminders.created", 1, { outcome: "success", sourceType });
  if (inserted.length === 0) {
    return jsonNoStore({ ok: true, duplicate: true }, { status: 200 });
  }
  const tzRows = (await sql`SELECT timezone FROM users WHERE id = ${user.id} LIMIT 1`) as Array<{ timezone?: string }>;
  const userTz = isValidTimeZone(tzRows[0]?.timezone) ? tzRows[0]!.timezone! : "UTC";
  return jsonNoStore({ reminder: mapRow(inserted[0], now, userTz, 0) }, { status: 201 });
}
