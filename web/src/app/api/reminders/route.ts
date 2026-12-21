import { metric } from "@vercel/functions";
import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { classifyTaskCategory, looksLikeOtp } from "@/lib/analyzer";
import { authenticateRequest } from "@/lib/auth";
import { getSql } from "@/lib/db";
import type { Priority, ReminderDTO, TaskCategory } from "@/lib/types";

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
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const sql = getSql();
  const rows = (await sql`
    SELECT *
    FROM reminders
    WHERE user_id = ${user.id} AND status != 'DISMISSED'
    ORDER BY score DESC, deadline_millis ASC
  `) as Record<string, unknown>[];

  return NextResponse.json({ reminders: rows.map(mapRow) });
}

export async function POST(request: NextRequest) {
  const user = await authenticateRequest(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const body = (await request.json()) as {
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

  const title = (body.title ?? "").trim().slice(0, 120);
  const note = (body.sourceSentence ?? "").trim().slice(0, 200);
  const deadlineMillis = Number(body.deadlineMillis ?? 0);
  if (!title || !Number.isFinite(deadlineMillis) || deadlineMillis <= 0) {
    return NextResponse.json({ error: "Title and valid deadlineMillis are required" }, { status: 400 });
  }
  // Never store OTP-like content, even when synced from an Android SMS build.
  if (looksLikeOtp(title) || looksLikeOtp(note)) {
    metric("mailmind.reminders.created", 1, { outcome: "otp_blocked", sourceType: "SMS" });
    return NextResponse.json({ error: "OTP content is blocked for privacy" }, { status: 400 });
  }

  const sourceType = body.sourceType === "SMS" ? "SMS" : "MANUAL";
  const sourceId = (body.sourceId ?? (sourceType === "SMS" ? "sim-1" : "manual")).slice(0, 80);
  const externalId = (body.externalId ?? crypto.randomUUID()).slice(0, 120);
  const taskCategory: TaskCategory =
    !body.taskCategory || body.taskCategory === "AUTO"
      ? classifyTaskCategory(title, note)
      : body.taskCategory;
  const priority: Priority =
    body.priority === "HIGH" || body.priority === "LOW" ? body.priority : "MEDIUM";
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
      ${(body.sender ?? (sourceType === "SMS" ? "SMS" : "Manual reminder")).slice(0, 120)},
      '', ${note}, ${deadlineMillis}, ${Number(body.customRemindAtMillis ?? 0)},
      ${body.morningReminderEnabled !== false}, ${body.followupCheckEnabled !== false},
      ${priority}, ${score}, 'ACTIVE', FALSE, FALSE, ${now}
    )
    ON CONFLICT (user_id, source_type, source_id, external_id) DO NOTHING
    RETURNING *
  `) as Record<string, unknown>[];

  metric("mailmind.reminders.created", 1, { outcome: "success", sourceType });
  if (inserted.length === 0) {
    return NextResponse.json({ ok: true, duplicate: true }, { status: 200 });
  }
  return NextResponse.json({ reminder: mapRow(inserted[0]) }, { status: 201 });
}
