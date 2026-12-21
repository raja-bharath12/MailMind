import { NextRequest, NextResponse } from "next/server";
import { getAppOrigin, getOAuthStateCookieName } from "@/lib/auth";
import { createPkceChallenge, encryptOAuthTransaction, randomBase64Url } from "@/lib/crypto";
import { checkRateLimit } from "@/lib/rateLimit";
import { getClientIpHashSource, withNoStore } from "@/lib/security";

export async function GET(request: NextRequest) {
  const origin = getAppOrigin(request);
  const ip = getClientIpHashSource(request);
  const rl = checkRateLimit("auth_start", ip, 20, 60_000);
  if (!rl.allowed) {
    const res = NextResponse.redirect(`${origin}/?authError=rate_limited`);
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return withNoStore(res);
  }

  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const sessionSecret = process.env.SESSION_SECRET?.trim();
  if (!clientId || !clientSecret || !sessionSecret || sessionSecret.length < 32) {
    return withNoStore(NextResponse.redirect(`${origin}/?authError=server_config`));
  }

  // Ensure the OAuth state cookie is set on the exact canonical host that Google redirects back to.
  const requestHost = request.headers.get("x-forwarded-host") || request.headers.get("host") || request.nextUrl.host;
  const canonicalHost = new URL(origin).host;
  if (requestHost && canonicalHost && requestHost !== canonicalHost) {
    return withNoStore(NextResponse.redirect(`${origin}/api/auth/google`));
  }

  const redirectUri = `${origin}/api/auth/callback/google`;
  const state = randomBase64Url(32);
  const codeVerifier = randomBase64Url(32);
  const codeChallenge = createPkceChallenge(codeVerifier);
  const nonce = randomBase64Url(32);
  const isHttps = origin.startsWith("https://");

  const txPayload = encryptOAuthTransaction(
    JSON.stringify({ state, codeVerifier, nonce, exp: Date.now() + 10 * 60 * 1000 })
  );

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile https://www.googleapis.com/auth/gmail.readonly",
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    nonce,
    state
  });

  const response = NextResponse.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  response.cookies.set(getOAuthStateCookieName(isHttps), txPayload, {
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax",
    path: "/",
    maxAge: 600
  });
  return withNoStore(response);
}
