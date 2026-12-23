import { NextRequest, NextResponse } from "next/server";
import { getAppOrigin } from "./auth";

export function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store, private, max-age=0");
  response.headers.set("Pragma", "no-cache");
  return response;
}

export function jsonNoStore(body: unknown, init?: ResponseInit): NextResponse {
  const response = NextResponse.json(body, init);
  return withNoStore(response);
}

// Defense-in-depth CSRF check for cookie-authenticated state-changing requests.
// Non-browser Authorization: Bearer calls (e.g. Android app) only bypass Origin checks
// when NO browser session cookie is attached.
export function verifySameOriginCsrf(request: NextRequest): boolean {
  const authHeader = request.headers.get("authorization") ?? "";
  const hasSessionCookie = Boolean(
    request.cookies.get("__Host-mm_session")?.value || request.cookies.get("mm_session")?.value
  );
  if (authHeader.startsWith("Bearer ") && !hasSessionCookie) {
    return true;
  }

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return false;
  }

  const allowedOrigins = new Set<string>([request.nextUrl.origin]);
  try {
    allowedOrigins.add(new URL(getAppOrigin(request)).origin);
  } catch {
    // Keep nextUrl.origin only.
  }

  const origin = request.headers.get("origin");
  if (origin) {
    return allowedOrigins.has(origin);
  }

  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return allowedOrigins.has(new URL(referer).origin);
    } catch {
      return false;
    }
  }

  // Allow direct non-browser requests only when no Sec-Fetch-Site/Origin/Referer is sent;
  // browsers always attach Origin or Referer on cross-site POST/PATCH/DELETE.
  return !fetchSite;
}

export function getClientIpHashSource(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}
