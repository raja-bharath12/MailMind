import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { clampTzOffset, shouldShowInAlerts } from "@/lib/categories";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";
import { isValidTimeZone, normalizeTimeZone } from "@/lib/timezone";
import type { AlertKind, NotificationDTO, Priority, SourceType } from "@/lib/types";

export async function GET(request: NextRequest) {
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }
  const tzOffset = clampTzOffset(request.nextUrl.searchParams.get("tzOffset"));
  const tzParam = request.nextUrl.searchParams.get("timezone");
  const now = Date.now();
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

  const rows = (await sql`
    SELECT n.*,
      r.source_id AS linked_source_id,
      r.source_type AS linked_source_type,
      r.task_category AS linked_task_category,
      r.subject AS linked_subject,
      r.status AS linked_status,
      r.needs_review AS linked_needs_review
    FROM notifications n
    LEFT JOIN reminders r ON r.id = n.reminder_id AND r.user_id = n.user_id
    WHERE n.user_id = ${user.id}
    ORDER BY n.fired_at_millis DESC
    LIMIT 150
  `) as Record<string, unknown>[];

  const filtered = rows.filter((r) => {
    if (selectedAccount) {
      const srcType = String(r.linked_source_type ?? r.source_type ?? "");
      const srcId = String(r.linked_source_id ?? "").toLowerCase();
      if (srcType === "EMAIL") {
        if (srcId && srcId !== selectedAccount) return false;
      } else if (!isPrimaryAccount) {
        return false;
      }
    }
    const status = String(r.linked_status ?? "ACTIVE");
    if (status === "DONE" || status === "DISMISSED") return false;
    if (Boolean(r.linked_needs_review)) return false;
    return shouldShowInAlerts(
      String(r.linked_task_category ?? "IMPORTANT_WORK"),
      String(r.title ?? ""),
      String(r.linked_subject ?? ""),
      Number(r.deadline_millis ?? 0),
      now,
      tzOffset,
      userTimeZone
    );
  }).slice(0, 100);

  const notifications: NotificationDTO[] = filtered.map((r) => ({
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

  return jsonNoStore({ notifications });
}

export async function PATCH(request: NextRequest) {
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }
  const rl = checkRateLimit("notifications_mutate", user.id, 60, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  let body: { action?: "mark_all_read" | "clear_read" | "mark_read"; id?: number };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonNoStore({ error: "Invalid JSON payload" }, { status: 400 });
  }
  const sql = getSql();

  if (body.action === "mark_all_read") {
    await sql`UPDATE notifications SET is_read = TRUE WHERE user_id = ${user.id} AND is_read = FALSE`;
  } else if (body.action === "clear_read") {
    await sql`DELETE FROM notifications WHERE user_id = ${user.id} AND is_read = TRUE`;
  } else if (body.action === "mark_read" && Number.isInteger(body.id) && Number(body.id) > 0) {
    await sql`UPDATE notifications SET is_read = TRUE WHERE id = ${Number(body.id)} AND user_id = ${user.id}`;
  } else {
    return jsonNoStore({ error: "Invalid notification action" }, { status: 400 });
  }
  return jsonNoStore({ ok: true });
}
