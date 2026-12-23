import { NextRequest } from "next/server";
import {
  authenticateRequest,
  getAppOrigin,
  HOST_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME
} from "@/lib/auth";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";

export async function POST(request: NextRequest) {
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }

  // Remove the user's push subscription / FCM token on sign-out so signed-out devices stop receiving alerts.
  const user = await authenticateRequest(request);
  if (user) {
    try {
      let endpoint = "";
      let deviceToken = "";
      const txt = await request.text();
      if (txt.trim()) {
        const parsed = JSON.parse(txt) as { endpoint?: string; deviceToken?: string };
        endpoint = typeof parsed.endpoint === "string" ? parsed.endpoint.trim() : "";
        deviceToken = typeof parsed.deviceToken === "string" ? parsed.deviceToken.trim() : "";
      }
      await ensureSchemaUpgrades();
      const sql = getSql();
      if (endpoint) {
        await sql`DELETE FROM push_subscriptions WHERE user_id = ${user.id} AND endpoint = ${endpoint}`;
      }
      if (deviceToken) {
        await sql`DELETE FROM device_tokens WHERE user_id = ${user.id} AND token = ${deviceToken}`;
      }
    } catch {
      // Never block sign-out on push cleanup failures.
    }
  }

  const isHttps = getAppOrigin(request).startsWith("https://");
  const response = jsonNoStore({ ok: true });
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax",
    path: "/",
    maxAge: 0
  });
  if (isHttps) {
    response.cookies.set(HOST_SESSION_COOKIE_NAME, "", {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: 0
    });
  }
  return response;
}
