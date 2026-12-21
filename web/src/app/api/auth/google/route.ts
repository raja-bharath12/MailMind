import { NextRequest, NextResponse } from "next/server";
import { getAppOrigin, OAUTH_STATE_COOKIE_NAME } from "@/lib/auth";
import { randomStateToken } from "@/lib/crypto";

export async function GET(request: NextRequest) {
  const origin = getAppOrigin(request);
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return NextResponse.redirect(`${origin}/?authError=server_config`);
  }

  // Ensure the OAuth state cookie is set on the exact canonical host that Google redirects back to.
  const requestHost = request.headers.get("x-forwarded-host") || request.headers.get("host") || request.nextUrl.host;
  const canonicalHost = new URL(origin).host;
  if (requestHost && canonicalHost && requestHost !== canonicalHost) {
    return NextResponse.redirect(`${origin}/api/auth/google`);
  }

  const redirectUri = `${origin}/api/auth/callback/google`;
  const state = randomStateToken();

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile https://www.googleapis.com/auth/gmail.readonly",
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state
  });

  const response = NextResponse.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  response.cookies.set(OAUTH_STATE_COOKIE_NAME, state, {
    httpOnly: true,
    secure: origin.startsWith("https://"),
    sameSite: "lax",
    path: "/",
    maxAge: 600
  });
  return response;
}
