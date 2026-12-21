import { metric } from "@vercel/functions";
import { NextRequest, NextResponse } from "next/server";
import {
  createSessionCookieValue,
  getAppOrigin,
  OAUTH_STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME
} from "@/lib/auth";
import { encryptToken } from "@/lib/crypto";
import { getSql } from "@/lib/db";

export async function GET(request: NextRequest) {
  const origin = getAppOrigin(request);
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  const expectedState = request.cookies.get(OAUTH_STATE_COOKIE_NAME)?.value;

  if (!code || !state || !expectedState || state !== expectedState) {
    metric("mailmind.auth.callback", 1, { outcome: "invalid_state" });
    return NextResponse.redirect(`${origin}/?authError=invalid_state`);
  }

  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    metric("mailmind.auth.callback", 1, { outcome: "misconfigured" });
    return NextResponse.redirect(`${origin}/?authError=server_config`);
  }

  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: `${origin}/api/auth/callback/google`,
        grant_type: "authorization_code"
      }),
      cache: "no-store"
    });
    if (!tokenRes.ok) {
      metric("mailmind.auth.callback", 1, { outcome: "token_exchange_failed" });
      return NextResponse.redirect(`${origin}/?authError=token_exchange`);
    }

    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
    };
    if (!tokenData.access_token) {
      return NextResponse.redirect(`${origin}/?authError=no_access_token`);
    }

    const userRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      cache: "no-store"
    });
    if (!userRes.ok) {
      return NextResponse.redirect(`${origin}/?authError=userinfo_failed`);
    }
    const profile = (await userRes.json()) as {
      sub?: string;
      email?: string;
      name?: string;
    };
    if (!profile.sub || !profile.email) {
      return NextResponse.redirect(`${origin}/?authError=missing_profile`);
    }

    const now = Date.now();
    const sql = getSql();
    await sql`
      INSERT INTO users (id, email, display_name, created_at, updated_at)
      VALUES (${profile.sub}, ${profile.email}, ${profile.name ?? ""}, ${now}, ${now})
      ON CONFLICT (id) DO UPDATE SET
        email = EXCLUDED.email,
        display_name = EXCLUDED.display_name,
        updated_at = EXCLUDED.updated_at
    `;

    const encryptedRefresh = tokenData.refresh_token ? encryptToken(tokenData.refresh_token) : null;
    if (encryptedRefresh) {
      await sql`
        INSERT INTO google_accounts (user_id, email, display_name, refresh_token_encrypted, enabled, needs_reconnect, last_sync_millis)
        VALUES (${profile.sub}, ${profile.email}, ${profile.name ?? ""}, ${encryptedRefresh}, TRUE, FALSE, 0)
        ON CONFLICT (user_id, email) DO UPDATE SET
          display_name = EXCLUDED.display_name,
          refresh_token_encrypted = EXCLUDED.refresh_token_encrypted,
          needs_reconnect = FALSE
      `;
    } else {
      await sql`
        INSERT INTO google_accounts (user_id, email, display_name, enabled, needs_reconnect, last_sync_millis)
        VALUES (${profile.sub}, ${profile.email}, ${profile.name ?? ""}, TRUE, FALSE, 0)
        ON CONFLICT (user_id, email) DO UPDATE SET
          display_name = EXCLUDED.display_name,
          needs_reconnect = FALSE
      `;
    }

    const cookieValue = createSessionCookieValue({
      id: profile.sub,
      email: profile.email,
      displayName: profile.name ?? ""
    });

    const response = NextResponse.redirect(`${origin}/`);
    response.cookies.delete(OAUTH_STATE_COOKIE_NAME);
    response.cookies.set(SESSION_COOKIE_NAME, cookieValue, {
      httpOnly: true,
      secure: origin.startsWith("https://"),
      sameSite: "lax",
      path: "/",
      maxAge: 14 * 24 * 60 * 60
    });
    metric("mailmind.auth.callback", 1, { outcome: "success" });
    return response;
  } catch {
    metric("mailmind.auth.callback", 1, { outcome: "error" });
    return NextResponse.redirect(`${origin}/?authError=callback_error`);
  }
}
