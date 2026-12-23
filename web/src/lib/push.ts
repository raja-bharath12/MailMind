import crypto from "crypto";
import { sendNotification, setVapidDetails } from "web-push";
import { redactSensitiveText } from "./analyzer";
import { ensureSchemaUpgrades, getSql } from "./db";

export interface PushNotificationPayload {
  title: string;
  body: string;
  tag: string;
  reminderId?: number;
  eventType: string;
  scheduledFor?: number;
  url?: string;
  actions?: Array<{ action: string; title: string }>;
}

let vapidInitialized = false;

export function isWebPushConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() &&
    process.env.VAPID_PRIVATE_KEY?.trim() &&
    process.env.VAPID_SUBJECT?.trim()
  );
}

export function isFcmConfigured(): boolean {
  return Boolean(
    process.env.FIREBASE_PROJECT_ID?.trim() &&
    process.env.FIREBASE_CLIENT_EMAIL?.trim() &&
    process.env.FIREBASE_PRIVATE_KEY?.trim()
  );
}

function ensureVapidConfigured(): boolean {
  if (!isWebPushConfigured()) return false;
  if (!vapidInitialized) {
    setVapidDetails(
      process.env.VAPID_SUBJECT!.trim(),
      process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!.trim(),
      process.env.VAPID_PRIVATE_KEY!.trim()
    );
    vapidInitialized = true;
  }
  return true;
}

const ALLOWED_PUSH_HOST_SUFFIXES = [
  "fcm.googleapis.com",
  "android.googleapis.com",
  ".push.services.mozilla.com",
  ".notify.windows.com",
  ".push.apple.com"
];

export function isValidPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== "string") return false;
  const trimmed = endpoint.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "https:" || !u.hostname || u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    // Block localhost and IP literals to prevent SSRF against internal services.
    if (host === "localhost" || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":")) {
      return false;
    }
    return ALLOWED_PUSH_HOST_SUFFIXES.some((suffix) =>
      suffix.startsWith(".") ? host.endsWith(suffix) : host === suffix
    );
  } catch {
    return false;
  }
}

export function buildSafePushPayload(input: {
  reminderId: number;
  title: string;
  timeLabel: string;
  accountLabel: string;
  eventType: string;
  scheduledFor: number;
  hideLockDetails: boolean;
}): PushNotificationPayload {
  const safeTitle = input.hideLockDetails
    ? "MailMind reminder"
    : redactSensitiveText(input.title).slice(0, 90);
  const safeBody = input.hideLockDetails
    ? `${input.timeLabel} · Tap to view details`
    : redactSensitiveText(`${input.timeLabel}${input.accountLabel ? ` · ${input.accountLabel}` : ""}`).slice(0, 160);

  return {
    title: safeTitle || "MailMind reminder",
    body: safeBody || "Open MailMind to view your deadline.",
    tag: `reminder-${input.reminderId}`,
    reminderId: input.reminderId,
    eventType: input.eventType,
    scheduledFor: input.scheduledFor,
    url: `/?reminderId=${encodeURIComponent(String(input.reminderId))}`,
    actions: [
      { action: "done", title: "Done" },
      { action: "snooze_1h", title: "Snooze 1h" }
    ]
  };
}

export async function sendWebPushToUser(
  userId: string,
  payload: PushNotificationPayload
): Promise<{ sent: number; deleted: number; failed: number }> {
  if (!ensureVapidConfigured()) {
    return { sent: 0, deleted: 0, failed: 0 };
  }
  await ensureSchemaUpgrades();
  const sql = getSql();
  const subs = (await sql`
    SELECT id, endpoint, p256dh, auth
    FROM push_subscriptions
    WHERE user_id = ${userId}
  `) as Array<{ id: number; endpoint: string; p256dh: string; auth: string }>;

  let sent = 0;
  let deleted = 0;
  let failed = 0;
  const serialized = JSON.stringify(payload);

  for (const sub of subs) {
    if (!isValidPushEndpoint(sub.endpoint)) {
      await sql`DELETE FROM push_subscriptions WHERE id = ${sub.id} AND user_id = ${userId}`;
      deleted++;
      continue;
    }
    try {
      await sendNotification(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth }
        },
        serialized,
        { TTL: 3600 }
      );
      sent++;
    } catch (err) {
      const statusCode = Number((err as { statusCode?: number })?.statusCode ?? 0);
      if (statusCode === 404 || statusCode === 410) {
        await sql`DELETE FROM push_subscriptions WHERE id = ${sub.id} AND user_id = ${userId}`;
        deleted++;
      } else {
        failed++;
      }
    }
  }
  return { sent, deleted, failed };
}

let fcmTokenCache: { accessToken: string; expiresAt: number } | null = null;

async function getFcmAccessToken(): Promise<string | null> {
  if (!isFcmConfigured()) return null;
  if (fcmTokenCache && fcmTokenCache.expiresAt > Date.now() + 60_000) {
    return fcmTokenCache.accessToken;
  }

  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL!.trim();
  const rawKey = process.env.FIREBASE_PRIVATE_KEY!.trim().replace(/\\n/g, "\n");
  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const claim = Buffer.from(
    JSON.stringify({
      iss: clientEmail,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: nowSec,
      exp: nowSec + 3600
    })
  ).toString("base64url");

  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${header}.${claim}`);
  const signature = signer.sign(rawKey, "base64url");
  const assertion = `${header}.${claim}.${signature}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    }),
    cache: "no-store"
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) return null;
  fcmTokenCache = {
    accessToken: data.access_token,
    expiresAt: Date.now() + Math.max(300, Number(data.expires_in ?? 3600)) * 1000
  };
  return data.access_token;
}

/**
 * Lightweight FCM HTTP v1 sender using Node crypto JWT signing (no heavy firebase-admin SDK needed).
 * Automatically prunes unregistered device tokens on 404 / UNREGISTERED responses.
 */
export async function sendFcmToUser(
  userId: string,
  payload: PushNotificationPayload
): Promise<{ sent: number; deleted: number; failed: number }> {
  if (!isFcmConfigured()) {
    return { sent: 0, deleted: 0, failed: 0 };
  }
  const projectId = process.env.FIREBASE_PROJECT_ID!.trim();
  const accessToken = await getFcmAccessToken();
  if (!accessToken) {
    return { sent: 0, deleted: 0, failed: 0 };
  }

  await ensureSchemaUpgrades();
  const sql = getSql();
  const tokens = (await sql`
    SELECT id, token FROM device_tokens WHERE user_id = ${userId}
  `) as Array<{ id: number; token: string }>;

  let sent = 0;
  let deleted = 0;
  let failed = 0;

  for (const row of tokens) {
    try {
      const res = await fetch(
        `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            message: {
              token: row.token,
              notification: { title: payload.title, body: payload.body },
              data: {
                reminderId: String(payload.reminderId ?? ""),
                eventType: payload.eventType,
                scheduledFor: String(payload.scheduledFor ?? 0),
                tag: payload.tag
              },
              android: {
                priority: "high",
                notification: { tag: payload.tag }
              }
            }
          }),
          signal: AbortSignal.timeout(10_000),
          cache: "no-store"
        }
      );
      if (res.ok) {
        sent++;
      } else if (res.status === 404 || res.status === 400) {
        const txt = await res.text();
        if (txt.includes("UNREGISTERED") || txt.includes("INVALID_ARGUMENT")) {
          await sql`DELETE FROM device_tokens WHERE id = ${row.id} AND user_id = ${userId}`;
          deleted++;
        } else {
          failed++;
        }
      } else {
        failed++;
      }
    } catch {
      failed++;
    }
  }
  return { sent, deleted, failed };
}
