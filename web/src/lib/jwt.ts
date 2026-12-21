import crypto from "crypto";
import { timingSafeEqualStrings } from "./crypto";

interface GoogleJwk extends crypto.JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

export interface VerifiedGoogleIdToken {
  sub: string;
  email: string;
  name: string;
  emailVerified: boolean;
  nonce?: string;
}

const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ALLOWED_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const JWKS_TTL_MS = 60 * 60 * 1000;

let cachedKeys: { fetchedAt: number; keys: GoogleJwk[] } | null = null;

async function fetchGoogleJwks(forceRefresh = false): Promise<GoogleJwk[]> {
  if (!forceRefresh && cachedKeys && Date.now() - cachedKeys.fetchedAt < JWKS_TTL_MS) {
    return cachedKeys.keys;
  }
  const res = await fetch(GOOGLE_JWKS_URL, { cache: "no-store" });
  if (!res.ok) {
    throw new Error("JWKS_FETCH_FAILED");
  }
  const data = (await res.json()) as { keys?: GoogleJwk[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  cachedKeys = { fetchedAt: Date.now(), keys };
  return keys;
}

function decodeJsonSegment<T>(segment: string): T | null {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

// Verifies Google ID token RS256 signature, issuer, audience, expiry, email verification, and optional OIDC nonce.
export async function verifyGoogleIdToken(
  idToken: string,
  expectedClientId: string,
  expectedNonce?: string
): Promise<VerifiedGoogleIdToken | null> {
  if (!idToken || !expectedClientId) {
    return null;
  }
  const parts = idToken.split(".");
  if (parts.length !== 3) {
    return null;
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeJsonSegment<{ alg?: string; kid?: string }>(headerB64);
  if (!header || header.alg !== "RS256" || !header.kid) {
    return null;
  }

  let keys = await fetchGoogleJwks(false);
  let jwk = keys.find((k) => k.kid === header.kid && k.kty === "RSA");
  if (!jwk) {
    keys = await fetchGoogleJwks(true);
    jwk = keys.find((k) => k.kid === header.kid && k.kty === "RSA");
  }
  if (!jwk) {
    return null;
  }

  try {
    const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
    const signedData = Buffer.from(`${headerB64}.${payloadB64}`, "ascii");
    const signature = Buffer.from(sigB64, "base64url");
    const validSig = crypto.verify("RSA-SHA256", signedData, publicKey, signature);
    if (!validSig) {
      return null;
    }
  } catch {
    return null;
  }

  const claims = decodeJsonSegment<{
    iss?: string;
    aud?: string;
    sub?: string;
    email?: string;
    email_verified?: boolean | string;
    name?: string;
    exp?: number;
    iat?: number;
    nbf?: number;
    nonce?: string;
  }>(payloadB64);

  if (!claims || !claims.iss || !ALLOWED_ISSUERS.has(claims.iss)) {
    return null;
  }
  if (!claims.aud || !timingSafeEqualStrings(claims.aud, expectedClientId)) {
    return null;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number" || claims.exp <= nowSec - 30) {
    return null;
  }
  if (typeof claims.iat === "number" && claims.iat > nowSec + 300) {
    return null;
  }
  if (typeof claims.nbf === "number" && claims.nbf > nowSec + 30) {
    return null;
  }
  if (expectedNonce) {
    if (!claims.nonce || !timingSafeEqualStrings(claims.nonce, expectedNonce)) {
      return null;
    }
  }

  const emailVerified = claims.email_verified === true || claims.email_verified === "true";
  if (!claims.sub || !claims.email || !emailVerified) {
    return null;
  }

  return {
    sub: claims.sub,
    email: claims.email,
    name: typeof claims.name === "string" ? claims.name : "",
    emailVerified,
    nonce: claims.nonce
  };
}
