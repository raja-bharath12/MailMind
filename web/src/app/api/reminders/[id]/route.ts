import { metric } from "@vercel/functions";
import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { getSql } from "@/lib/db";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await authenticateRequest(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await context.params;
  const reminderId = Number(id);
  if (!Number.isInteger(reminderId) || reminderId <= 0) {
    return NextResponse.json({ error: "Invalid id" }, { status: 400 });
  }

  const body = (await request.json()) as {
    action?: "done" | "reopen" | "snooze_1h" | "edit";
    title?: string;
    deadlineMillis?: number;
    priority?: "HIGH" | "MEDIUM" | "LOW";
  };

  const sql = getSql();
  const now = Date.now();

  if (body.action === "done") {
    await sql`
      UPDATE reminders
      SET status = 'DONE', completed_at_millis = ${now}
      WHERE id = ${reminderId} AND user_id = ${user.id}
    `;
    await sql`UPDATE notifications SET is_read = TRUE WHERE reminder_id = ${reminderId} AND user_id = ${user.id}`;
    metric("mailmind.reminders.completed", 1, { outcome: "success" });
    return NextResponse.json({ ok: true });
  }

  if (body.action === "snooze_1h") {
    const snoozeAt = now + 60 * 60 * 1000;
    await sql`
      UPDATE reminders
      SET status = 'ACTIVE', custom_remind_at_millis = ${snoozeAt}, notified_main_at = 0, notified_followup_at = 0
      WHERE id = ${reminderId} AND user_id = ${user.id}
    `;
    await sql`UPDATE notifications SET is_read = TRUE WHERE reminder_id = ${reminderId} AND user_id = ${user.id}`;
    return NextResponse.json({ ok: true, snoozeAt });
  }

  if (body.action === "reopen") {
    await sql`
      UPDATE reminders
      SET status = 'ACTIVE', completed_at_millis = 0
      WHERE id = ${reminderId} AND user_id = ${user.id}
    `;
    return NextResponse.json({ ok: true });
  }

  if (body.title || body.deadlineMillis || body.priority) {
    await sql`
      UPDATE reminders
      SET
        title = COALESCE(${body.title?.trim() ?? null}, title),
        deadline_millis = COALESCE(${body.deadlineMillis ?? null}, deadline_millis),
        priority = COALESCE(${body.priority ?? null}, priority),
        is_unsure = FALSE
      WHERE id = ${reminderId} AND user_id = ${user.id}
    `;
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await authenticateRequest(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await context.params;
  const reminderId = Number(id);
  if (!Number.isInteger(reminderId) || reminderId <= 0) {
    return NextResponse.json({ error: "Invalid id" }, { status: 400 });
  }

  const sql = getSql();
  const rows = (await sql`
    SELECT source_type FROM reminders WHERE id = ${reminderId} AND user_id = ${user.id} LIMIT 1
  `) as Array<{ source_type: string }>;

  if (rows.length === 0) {
    return NextResponse.json({ ok: true });
  }

  await sql`DELETE FROM notifications WHERE reminder_id = ${reminderId} AND user_id = ${user.id}`;
  // Keep DISMISSED tombstones for EMAIL/SMS so sync never recreates removed items.
  if (rows[0].source_type === "MANUAL") {
    await sql`DELETE FROM reminders WHERE id = ${reminderId} AND user_id = ${user.id}`;
  } else {
    await sql`
      UPDATE reminders SET status = 'DISMISSED', completed_at_millis = 0
      WHERE id = ${reminderId} AND user_id = ${user.id}
    `;
  }
  metric("mailmind.reminders.removed", 1, { sourceType: rows[0].source_type });
  return NextResponse.json({ ok: true });
}
