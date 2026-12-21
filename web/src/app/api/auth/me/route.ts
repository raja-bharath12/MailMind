import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { getSql, isDbConfigured } from "@/lib/db";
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
  const accounts = await sql`
    SELECT id, email, display_name, enabled, needs_reconnect, last_sync_millis
    FROM google_accounts
    WHERE user_id = ${user.id}
    ORDER BY id ASC
  `;
  return jsonNoStore({ user, accounts });
}
