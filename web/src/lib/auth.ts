import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { signSessionValue, verifySessionValue } from "./crypto";
import { getSql } from "./db";
import { verifyGoogleIdToken } from "./jwt";
import type { SessionUser } from "./types";

export const SESSION_COOKIE_NAME = "mm_session";
export const HOST_SESSION_COOKIE_NAME = "__Host-mm_session";
export const OAUTH_STATE_COOKIE_NAME = "mm_oauth_state";
export const HOST_OAUTH_STATE_COOKIE_NAME = "__Host-mm_oauth_state";

export const SESSION_TTL_SECONDS = 14 * 24 * 60 * 60;
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;

interface SessionPayload extends SessionUser {
  iat: number;
  exp: number;
}

export function getSessionCookieName(isHttps: boolean): string {
  return isHttps ? HOST_SESSION_COOKIE_NAME : SESSION_COOKIE_NAME;
}

export function getOAuthStateCookieName(isHttps: boolean): string {
  return isHttps ? HOST_OAUTH_STATE_COOKIE_NAME : OAUTH_STATE_COOKIE_NAME;
}

export function readSessionCookieFromStore(store: { get(name: string): { value: string } | undefined }): string | undefined {
  return store.get(HOST_SESSION_COOKIE_NAME)?.value ?? store.get(SESSION_COOKIE_NAME)?.value;
}

export function readOAuthStateCookieFromRequest(request: NextRequest): string | undefined {
  return (
    request.cookies.get(HOST_OAUTH_STATE_COOKIE_NAME)?.value ??
    request.cookies.get(OAUTH_STATE_COOKIE_NAME)?.value
  );
}

export function createSessionCookieValue(user: SessionUser): string {
  const now = Date.now();
  const payload: SessionPayload = {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    iat: now,
    exp: now + SESSION_TTL_MS
  };
  return signSessionValue(JSON.stringify(payload));
}

export function parseSessionCookieValue(raw: string | undefined): SessionUser | null {
  if (!raw) {
    return null;
  }
  const decoded = verifySessionValue(raw);
  if (!decoded) {
    return null;
  }
  try {
    const parsed = JSON.parse(decoded) as SessionPayload;
    const now = Date.now();
    if (
      typeof parsed.id !== "string" ||
      !parsed.id ||
      typeof parsed.email !== "string" ||
      !parsed.email ||
      typeof parsed.exp !== "number" ||
      typeof parsed.iat !== "number" ||
      parsed.exp <= now ||
      parsed.exp > now + SESSION_TTL_MS + 60_000 ||
      parsed.iat > now + 60_000
    ) {
      return null;
    }
    return {
      id: parsed.id,
      email: parsed.email,
      displayName: typeof parsed.displayName === "string" ? parsed.displayName : ""
    };
  } catch {
    return null;
  }
}

export async function getServerSessionUser(): Promise<SessionUser | null> {
  const store = await cookies();
  return parseSessionCookieValue(readSessionCookieFromStore(store));
}

// Supports both Web (HttpOnly HMAC-SHA512 cookie) and Android APK (Authorization: Bearer <Google ID token> verified via RS256 JWKS).
export async function authenticateRequest(request: NextRequest): Promise<SessionUser | null> {
  const cookieUser = parseSessionCookieValue(readSessionCookieFromStore(request.cookies));
  if (cookieUser) {
    return cookieUser;
  }

  const authHeader = request.headers.get("authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return null;
  }
  const idToken = authHeader.slice(7).trim();
  const expectedClientId = process.env.GOOGLE_CLIENT_ID?.trim() ?? "";
  if (!idToken || !expectedClientId) {
    return null;
  }

  try {
    const verified = await verifyGoogleIdToken(idToken, expectedClientId);
    if (!verified) {
      return null;
    }
    const now = Date.now();
    const sql = getSql();
    await sql`
      INSERT INTO users (id, email, display_name, created_at, updated_at)
      VALUES (${verified.sub}, ${verified.email}, ${verified.name}, ${now}, ${now})
      ON CONFLICT (id) DO UPDATE SET
        email = EXCLUDED.email,
        display_name = EXCLUDED.display_name,
        updated_at = EXCLUDED.updated_at
    `;
    return {
      id: verified.sub,
      email: verified.email,
      displayName: verified.name
    };
  } catch {
    return null;
  }
}

export function getAppOrigin(request: NextRequest): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  return request.nextUrl.origin;
}
