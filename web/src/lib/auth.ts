import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { signValue, verifySignedValue } from "./crypto";
import { getSql } from "./db";
import type { SessionUser } from "./types";

export const SESSION_COOKIE_NAME = "mm_session";
export const OAUTH_STATE_COOKIE_NAME = "mm_oauth_state";
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

interface SessionPayload extends SessionUser {
  exp: number;
}

export function createSessionCookieValue(user: SessionUser): string {
  const payload: SessionPayload = {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    exp: Date.now() + SESSION_TTL_MS
  };
  return signValue(JSON.stringify(payload));
}

export function parseSessionCookieValue(raw: string | undefined): SessionUser | null {
  if (!raw) {
    return null;
  }
  const decoded = verifySignedValue(raw);
  if (!decoded) {
    return null;
  }
  try {
    const parsed = JSON.parse(decoded) as SessionPayload;
    if (!parsed.id || !parsed.email || typeof parsed.exp !== "number" || parsed.exp < Date.now()) {
      return null;
    }
    return {
      id: parsed.id,
      email: parsed.email,
      displayName: parsed.displayName ?? ""
    };
  } catch {
    return null;
  }
}

export async function getServerSessionUser(): Promise<SessionUser | null> {
  const store = await cookies();
  return parseSessionCookieValue(store.get(SESSION_COOKIE_NAME)?.value);
}

// Supports both Web (HttpOnly cookie) and Android APK (Authorization: Bearer <Google ID token>).
export async function authenticateRequest(request: NextRequest): Promise<SessionUser | null> {
  const cookieUser = parseSessionCookieValue(request.cookies.get(SESSION_COOKIE_NAME)?.value);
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
    const res = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
      { cache: "no-store" }
    );
    if (!res.ok) {
      return null;
    }
    const info = (await res.json()) as {
      sub?: string;
      email?: string;
      name?: string;
      aud?: string;
      email_verified?: string;
    };
    if (info.aud !== expectedClientId || !info.sub || !info.email || info.email_verified !== "true") {
      return null;
    }
    const now = Date.now();
    const sql = getSql();
    await sql`
      INSERT INTO users (id, email, display_name, created_at, updated_at)
      VALUES (${info.sub}, ${info.email}, ${info.name ?? ""}, ${now}, ${now})
      ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, display_name = EXCLUDED.display_name, updated_at = EXCLUDED.updated_at
    `;
    return {
      id: info.sub,
      email: info.email,
      displayName: info.name ?? ""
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
