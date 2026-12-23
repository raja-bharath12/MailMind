import { isDbConfigured } from "@/lib/db";
import { isFcmConfigured, isWebPushConfigured } from "@/lib/push";
import { isPubSubConfigured } from "@/lib/pubsub";
import { jsonNoStore } from "@/lib/security";

export async function GET() {
  const sessionSecret = process.env.SESSION_SECRET?.trim() ?? "";
  const encKey = process.env.TOKEN_ENCRYPTION_KEY?.trim() ?? "";
  const cronSecret = process.env.CRON_SECRET?.trim() ?? "";
  return jsonNoStore({
    ok: true,
    databaseConfigured: isDbConfigured(),
    googleClientConfigured: Boolean(process.env.GOOGLE_CLIENT_ID?.trim()),
    googleSecretConfigured: Boolean(process.env.GOOGLE_CLIENT_SECRET?.trim()),
    sessionConfigured: sessionSecret.length >= 32,
    encryptionConfigured: encKey.length >= 32,
    appUrlConfigured: Boolean(process.env.NEXT_PUBLIC_APP_URL?.trim()),
    aiTriageConfigured: Boolean(process.env.GEMINI_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim()),
    webPushConfigured: isWebPushConfigured(),
    cronConfigured: cronSecret.length >= 16,
    pubsubConfigured: isPubSubConfigured(),
    fcmConfigured: isFcmConfigured()
  });
}
