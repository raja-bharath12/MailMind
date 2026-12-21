import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { getSql } from "@/lib/db";
import type { AlertKind, NotificationDTO, Priority, SourceType } from "@/lib/types";

export async function GET(request: NextRequest) {
  const user = await authenticateRequest(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const sql = getSql();
  const rows = (await sql`
    SELECT * FROM notifications
    WHERE user_id = ${user.id}
    ORDER BY fired_at_millis DESC
    LIMIT 100
  `) as Record<string, unknown>[];

  const notifications: NotificationDTO[] = rows.map((r) => ({
    id: Number(r.id),
    reminderId: r.reminder_id === null ? null : Number(r.reminder_id),
    kind: String(r.kind) as AlertKind,
    title: String(r.title),
    sender: String(r.sender),
    sourceType: String(r.source_type) as SourceType,
    priority: String(r.priority) as Priority,
    message: String(r.message),
    deadlineMillis: Number(r.deadline_millis),
    firedAtMillis: Number(r.fired_at_millis),
    isRead: Boolean(r.is_read)
  }));

  return NextResponse.json({ notifications });
}

export async function PATCH(request: NextRequest) {
  const user = await authenticateRequest(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const body = (await request.json()) as { action?: "mark_all_read" | "clear_read" | "mark_read"; id?: number };
  const sql = getSql();

  if (body.action === "mark_all_read") {
    await sql`UPDATE notifications SET is_read = TRUE WHERE user_id = ${user.id} AND is_read = FALSE`;
  } else if (body.action === "clear_read") {
    await sql`DELETE FROM notifications WHERE user_id = ${user.id} AND is_read = TRUE`;
  } else if (body.action === "mark_read" && body.id) {
    await sql`UPDATE notifications SET is_read = TRUE WHERE id = ${body.id} AND user_id = ${user.id}`;
  }
  return NextResponse.json({ ok: true });
}
