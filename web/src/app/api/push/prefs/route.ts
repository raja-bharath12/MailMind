import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import { DEFAULT_NOTIFICATION_PREFS, type NotificationPrefs } from "@/lib/notify_schedule";
import { isWebPushConfigured } from "@/lib/push";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";

export const runtime = "nodejs";

function clampHour(val: unknown, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(23, Math.trunc(n)));
}

export async function GET(request: NextRequest) {
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }
  await ensureSchemaUpgrades();
  const sql = getSql();

  const rows = (await sql`
    SELECT * FROM notification_prefs WHERE user_id = ${user.id} LIMIT 1
  `) as Record<string, unknown>[];

  const subCountRows = (await sql`
    SELECT COUNT(*)::int AS cnt FROM push_subscriptions WHERE user_id = ${user.id}
  `) as Array<{ cnt: number }>;

  const prefs: NotificationPrefs = rows.length === 0
    ? DEFAULT_NOTIFICATION_PREFS
    : {
        morningEnabled: Boolean(rows[0].morning_enabled),
        oneDayEnabled: Boolean(rows[0].one_day_enabled),
        twoHoursEnabled: Boolean(rows[0].two_hours_enabled),
        atDeadlineEnabled: Boolean(rows[0].at_deadline_enabled),
        followupEnabled: Boolean(rows[0].followup_enabled),
        newMailEnabled: Boolean(rows[0].new_mail_enabled),
        quietStartHour: clampHour(rows[0].quiet_start_hour, 22),
        quietEndHour: clampHour(rows[0].quiet_end_hour, 6),
        hideLockDetails: Boolean(rows[0].hide_lock_details)
      };

  return jsonNoStore({
    prefs,
    subscriptionCount: Number(subCountRows[0]?.cnt ?? 0),
    webPushConfigured: isWebPushConfigured(),
    vapidPublicKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || null
  });
}

export async function PUT(request: NextRequest) {
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }
  const rl = checkRateLimit("push_prefs", user.id, 30, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  let body: Partial<NotificationPrefs>;
  try {
    body = (await request.json()) as Partial<NotificationPrefs>;
  } catch {
    return jsonNoStore({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const prefs: NotificationPrefs = {
    morningEnabled: body.morningEnabled !== false,
    oneDayEnabled: body.oneDayEnabled !== false,
    twoHoursEnabled: body.twoHoursEnabled !== false,
    atDeadlineEnabled: body.atDeadlineEnabled !== false,
    followupEnabled: body.followupEnabled !== false,
    newMailEnabled: body.newMailEnabled !== false,
    quietStartHour: clampHour(body.quietStartHour, 22),
    quietEndHour: clampHour(body.quietEndHour, 6),
    hideLockDetails: Boolean(body.hideLockDetails)
  };

  await ensureSchemaUpgrades();
  const sql = getSql();
  const now = Date.now();
  await sql`
    INSERT INTO notification_prefs (
      user_id, morning_enabled, one_day_enabled, two_hours_enabled,
      at_deadline_enabled, followup_enabled, new_mail_enabled,
      quiet_start_hour, quiet_end_hour, hide_lock_details, updated_at
    ) VALUES (
      ${user.id}, ${prefs.morningEnabled}, ${prefs.oneDayEnabled}, ${prefs.twoHoursEnabled},
      ${prefs.atDeadlineEnabled}, ${prefs.followupEnabled}, ${prefs.newMailEnabled},
      ${prefs.quietStartHour}, ${prefs.quietEndHour}, ${prefs.hideLockDetails}, ${now}
    )
    ON CONFLICT (user_id) DO UPDATE SET
      morning_enabled = EXCLUDED.morning_enabled,
      one_day_enabled = EXCLUDED.one_day_enabled,
      two_hours_enabled = EXCLUDED.two_hours_enabled,
      at_deadline_enabled = EXCLUDED.at_deadline_enabled,
      followup_enabled = EXCLUDED.followup_enabled,
      new_mail_enabled = EXCLUDED.new_mail_enabled,
      quiet_start_hour = EXCLUDED.quiet_start_hour,
      quiet_end_hour = EXCLUDED.quiet_end_hour,
      hide_lock_details = EXCLUDED.hide_lock_details,
      updated_at = EXCLUDED.updated_at
  `;

  return jsonNoStore({ ok: true, prefs });
}
