import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { isWebPushConfigured, sendWebPushToUser } from "@/lib/push";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }
  const rl = checkRateLimit("push_test", user.id, 10, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  if (!isWebPushConfigured()) {
    return jsonNoStore(
      { ok: false, configured: false, error: "Web Push VAPID keys are not configured on the server yet." },
      { status: 503 }
    );
  }

  const result = await sendWebPushToUser(user.id, {
    title: "MailMind test notification",
    body: "Push alerts are working! You will receive reminders even when this tab is closed.",
    tag: "mailmind-test",
    eventType: "TEST",
    url: "/",
    actions: []
  });

  if (result.sent === 0 && result.failed === 0) {
    return jsonNoStore({
      ok: false,
      configured: true,
      noSubscription: true,
      error: "No active push subscription found for your account. Tap Enable notifications first.",
      ...result
    });
  }
  return jsonNoStore({ ok: result.sent > 0, configured: true, ...result });
}
