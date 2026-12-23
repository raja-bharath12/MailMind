import { NextRequest, NextResponse } from "next/server";
import { getAppOrigin, getOAuthStateCookieName, getServerSessionUser } from "@/lib/auth";
import { createPkceChallenge, encryptOAuthTransaction, randomBase64Url } from "@/lib/crypto";
import { checkRateLimit } from "@/lib/rateLimit";
import { getClientIpHashSource, withNoStore } from "@/lib/security";

type AuthMode = "signin" | "gmail" | "link" | "send";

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

  const rawMode = request.nextUrl.searchParams.get("mode");
  const modeParam: AuthMode =
    rawMode === "link" ? "link"
      : rawMode === "gmail" ? "gmail"
        : rawMode === "send" ? "send"
          : "signin";
  const loginHint = (request.nextUrl.searchParams.get("hint") ?? "").trim().slice(0, 120);

  // Ensure the OAuth state cookie is set on the exact canonical host that Google redirects back to.
  const requestHost = request.headers.get("x-forwarded-host") || request.headers.get("host") || request.nextUrl.host;
  const canonicalHost = new URL(origin).host;
  if (requestHost && canonicalHost && requestHost !== canonicalHost) {
    const nextUrl = new URL(`${origin}/api/auth/google`);
    if (modeParam !== "signin") nextUrl.searchParams.set("mode", modeParam);
    if (loginHint) nextUrl.searchParams.set("hint", loginHint);
    return withNoStore(NextResponse.redirect(nextUrl.toString()));
  }

  let ownerUserId: string | null = null;
  if (modeParam === "link" || modeParam === "gmail" || modeParam === "send") {
    const currentUser = await getServerSessionUser();
    if (!currentUser) {
      return withNoStore(NextResponse.redirect(`${origin}/?authError=invalid_state`));
    }
    ownerUserId = currentUser.id;
  }

  const redirectUri = `${origin}/api/auth/callback/google`;
  const state = randomBase64Url(32);
  const codeVerifier = randomBase64Url(32);
  const codeChallenge = createPkceChallenge(codeVerifier);
  const nonce = randomBase64Url(32);
  const isHttps = origin.startsWith("https://");

  const txPayload = encryptOAuthTransaction(
    JSON.stringify({
      state,
      codeVerifier,
      nonce,
      mode: modeParam,
      ownerUserId,
      exp: Date.now() + 10 * 60 * 1000
    })
  );

  // Incremental OAuth:
  // - mode=signin requests basic identity only (no scary Gmail warning on initial sign-in).
  // - mode=gmail / mode=link requests read-only Gmail access only after the user checks the in-app consent box.
  const requestsGmail = modeParam === "gmail" || modeParam === "link" || modeParam === "send";
  const scope = modeParam === "send"
    ? "openid email profile https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send"
    : requestsGmail
      ? "openid email profile https://www.googleapis.com/auth/gmail.readonly"
      : "openid email profile";

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope,
    include_granted_scopes: "true",
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    nonce,
    state
  });

  if (requestsGmail) {
    params.set("access_type", "offline");
    params.set("prompt", modeParam === "link" ? "select_account consent" : "consent");
  } else {
    params.set("prompt", "select_account");
  }
  if (loginHint && loginHint.includes("@")) {
    params.set("login_hint", loginHint);
  }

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
