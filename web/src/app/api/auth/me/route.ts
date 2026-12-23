import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { ensureSchemaUpgrades, getSql, isDbConfigured } from "@/lib/db";
import { jsonNoStore } from "@/lib/security";

export async function GET(request: NextRequest) {
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ user: null, accounts: [] }, { status: 401 });
  }
  if (!isDbConfigured()) {
    return jsonNoStore({ error: "Database not configured" }, { status: 503 });
  }
  const sql = getSql();
  await ensureSchemaUpgrades();

  const userRows = (await sql`
    SELECT timezone, ai_consent FROM users WHERE id = ${user.id} LIMIT 1
  `) as Array<{ timezone?: string; ai_consent?: boolean }>;

  const accounts = (await sql`
    SELECT id, email, display_name, color, enabled, needs_reconnect, COALESCE(send_enabled, FALSE) AS send_enabled, last_sync_millis
    FROM google_accounts
    WHERE user_id = ${user.id}
    ORDER BY id ASC
  `) as Array<{
    id: number;
    email: string;
    display_name: string;
    color: number;
    enabled: boolean;
    needs_reconnect: boolean;
    send_enabled: boolean;
    last_sync_millis: string | number;
  }>;

  return jsonNoStore({
    user: {
      ...user,
      timezone: userRows[0]?.timezone || "UTC",
      aiConsent: Boolean(userRows[0]?.ai_consent)
    },
    accounts: accounts.map((a) => ({
      ...a,
      id: Number(a.id),
      color: Number(a.color ?? 0x3b5bdb),
      send_enabled: Boolean(a.send_enabled),
      is_primary: a.email.toLowerCase() === user.email.toLowerCase()
    }))
  });
}
