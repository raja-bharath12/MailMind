import { timingSafeEqualStrings } from "./crypto";
import { verifyGoogleIdToken } from "./jwt";

export function isPubSubConfigured(): boolean {
  return Boolean(process.env.PUBSUB_AUDIENCE?.trim() && process.env.GMAIL_PUBSUB_TOPIC?.trim());
}

/**
 * Verifies the OIDC Bearer JWT sent by Google Cloud Pub/Sub push subscriptions.
 * Reuses our RS256 Google JWKS verifier and checks the expected audience + service account email.
 */
export async function verifyPubSubPushAuth(authorizationHeader: string | null): Promise<boolean> {
  const audience = process.env.PUBSUB_AUDIENCE?.trim();
  const expectedEmail = process.env.PUBSUB_SERVICE_ACCOUNT?.trim().toLowerCase();
  if (!audience || !authorizationHeader || !authorizationHeader.startsWith("Bearer ")) {
    return false;
  }
  const token = authorizationHeader.slice(7).trim();
  if (!token) return false;

  try {
    const verified = await verifyGoogleIdToken(token, audience);
    if (!verified || !verified.emailVerified) {
      return false;
    }
    if (expectedEmail && !timingSafeEqualStrings(verified.email.toLowerCase(), expectedEmail)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
