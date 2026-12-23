import { metric } from "@vercel/functions";
import { NextRequest, NextResponse } from "next/server";
import {
  createSessionCookieValue,
  getAppOrigin,
  getOAuthStateCookieName,
  getServerSessionUser,
  getSessionCookieName,
  readOAuthStateCookieFromRequest,
  SESSION_TTL_SECONDS
} from "@/lib/auth";
import {
  buildTokenAad,
  decryptOAuthTransaction,
  encryptToken,
  timingSafeEqualStrings
} from "@/lib/crypto";
import { getSql } from "@/lib/db";
import { verifyGoogleIdToken } from "@/lib/jwt";
import { checkRateLimit } from "@/lib/rateLimit";
import { getClientIpHashSource, withNoStore } from "@/lib/security";

const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
const ACCOUNT_COLORS = [0x3b5bdb, 0x0ca678, 0xf08c00, 0xae3ec9, 0xe03131, 0x1098ad];

interface OAuthTx {
  state: string;
  codeVerifier: string;
  nonce: string;
  mode?: "signin" | "gmail" | "link" | "send";
  ownerUserId?: string | null;
  exp: number;
}

function clearOAuthCookie(response: NextResponse, isHttps: boolean) {
  response.cookies.set(getOAuthStateCookieName(isHttps), "", {
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax",
    path: "/",
    maxAge: 0
  });
}

function redirectWithAuthError(origin: string, code: string, isHttps: boolean): NextResponse {
  const res = NextResponse.redirect(`${origin}/?authError=${encodeURIComponent(code)}`);
  clearOAuthCookie(res, isHttps);
  return withNoStore(res);
}

export async function GET(request: NextRequest) {
  const origin = getAppOrigin(request);
  const isHttps = origin.startsWith("https://");

  const ip = getClientIpHashSource(request);
  const rl = checkRateLimit("auth_callback", ip, 20, 60_000);
  if (!rl.allowed) {
    const res = redirectWithAuthError(origin, "rate_limited", isHttps);
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  const oauthError = request.nextUrl.searchParams.get("error");
  if (oauthError) {
    metric("mailmind.auth.callback", 1, { outcome: "oauth_denied" });
    return redirectWithAuthError(origin, oauthError === "access_denied" ? "access_denied" : "callback_error", isHttps);
  }

  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  const encryptedTx = readOAuthStateCookieFromRequest(request);
  const rawTx = encryptedTx ? decryptOAuthTransaction(encryptedTx) : null;

  let tx: OAuthTx | null = null;
  if (rawTx) {
    try {
      tx = JSON.parse(rawTx) as OAuthTx;
    } catch {
      tx = null;
    }
  }

  if (
    !code ||
    !state ||
    !tx ||
    !tx.state ||
    !tx.codeVerifier ||
    !tx.nonce ||
    typeof tx.exp !== "number" ||
    tx.exp < Date.now() ||
    !timingSafeEqualStrings(state, tx.state)
  ) {
    metric("mailmind.auth.callback", 1, { outcome: "invalid_state" });
    return redirectWithAuthError(origin, "invalid_state", isHttps);
  }

  const isGmailGrant = tx.mode === "gmail" || tx.mode === "link" || tx.mode === "send";
  const isSendGrant = tx.mode === "send";
  if (isGmailGrant) {
    const currentUser = await getServerSessionUser();
    if (!currentUser || !tx.ownerUserId || !timingSafeEqualStrings(currentUser.id, tx.ownerUserId)) {
      metric("mailmind.auth.callback", 1, { outcome: "link_session_mismatch" });
      return redirectWithAuthError(origin, "invalid_state", isHttps);
    }
  }

  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    metric("mailmind.auth.callback", 1, { outcome: "misconfigured" });
    return redirectWithAuthError(origin, "server_config", isHttps);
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
        grant_type: "authorization_code",
        code_verifier: tx.codeVerifier
      }),
      cache: "no-store"
    });
    if (!tokenRes.ok) {
      metric("mailmind.auth.callback", 1, { outcome: "token_exchange_failed" });
      return redirectWithAuthError(origin, "token_exchange", isHttps);
    }

    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      id_token?: string;
      scope?: string;
    };
    if (!tokenData.access_token || !tokenData.id_token) {
      metric("mailmind.auth.callback", 1, { outcome: "missing_tokens" });
      return redirectWithAuthError(origin, "no_access_token", isHttps);
    }

    const grantedScopes = new Set((tokenData.scope ?? "").split(/\s+/).filter(Boolean));
    if (isGmailGrant && !grantedScopes.has(GMAIL_READONLY_SCOPE)) {
      metric("mailmind.auth.callback", 1, { outcome: "scope_denied" });
      return redirectWithAuthError(origin, "scope_denied", isHttps);
    }
    const sendGranted = grantedScopes.has(GMAIL_SEND_SCOPE);

    // Cryptographically verify RS256 ID token signature, issuer, audience, expiry, email verification, and OIDC nonce.
    const verified = await verifyGoogleIdToken(tokenData.id_token, clientId, tx.nonce);
    if (!verified) {
      metric("mailmind.auth.callback", 1, { outcome: "invalid_id_token" });
      return redirectWithAuthError(origin, "token_exchange", isHttps);
    }

    const now = Date.now();
    const sql = getSql();
    const targetUserId = isGmailGrant && tx.ownerUserId ? tx.ownerUserId : verified.sub;

    if (!isGmailGrant) {
      // Step 1: basic sign-in creates/updates the user profile without requesting Gmail access yet.
      await sql`
        INSERT INTO users (id, email, display_name, created_at, updated_at)
        VALUES (${verified.sub}, ${verified.email}, ${verified.name}, ${now}, ${now})
        ON CONFLICT (id) DO UPDATE SET
          email = EXCLUDED.email,
          display_name = EXCLUDED.display_name,
          updated_at = EXCLUDED.updated_at
      `;

      const cookieValue = createSessionCookieValue({
        id: verified.sub,
        email: verified.email,
        displayName: verified.name
      });

      const response = NextResponse.redirect(`${origin}/`);
      clearOAuthCookie(response, isHttps);
      response.cookies.set(getSessionCookieName(isHttps), cookieValue, {
        httpOnly: true,
        secure: isHttps,
        sameSite: "lax",
        path: "/",
        maxAge: SESSION_TTL_SECONDS
      });
      metric("mailmind.auth.callback", 1, { outcome: "signin_success" });
      return withNoStore(response);
    }

    // Step 2: user checked the in-app Gmail consent box and granted read-only Gmail access.
    const existingCountRows = (await sql`
      SELECT COUNT(*)::int AS cnt FROM google_accounts WHERE user_id = ${targetUserId}
    `) as Array<{ cnt: number }>;
    const nextColor = ACCOUNT_COLORS[(existingCountRows[0]?.cnt ?? 0) % ACCOUNT_COLORS.length];

    const encryptedRefresh = tokenData.refresh_token
      ? encryptToken(tokenData.refresh_token, buildTokenAad(targetUserId, verified.email))
      : null;

    if (encryptedRefresh) {
      await sql`
        INSERT INTO google_accounts (user_id, email, display_name, refresh_token_encrypted, color, enabled, needs_reconnect, send_enabled, last_sync_millis)
        VALUES (${targetUserId}, ${verified.email}, ${verified.name}, ${encryptedRefresh}, ${nextColor}, TRUE, FALSE, ${sendGranted}, 0)
        ON CONFLICT (user_id, email) DO UPDATE SET
          display_name = EXCLUDED.display_name,
          refresh_token_encrypted = EXCLUDED.refresh_token_encrypted,
          needs_reconnect = FALSE,
          send_enabled = CASE WHEN ${isSendGrant} THEN ${sendGranted} ELSE google_accounts.send_enabled END
      `;
    } else {
      await sql`
        INSERT INTO google_accounts (user_id, email, display_name, color, enabled, needs_reconnect, send_enabled, last_sync_millis)
        VALUES (${targetUserId}, ${verified.email}, ${verified.name}, ${nextColor}, TRUE, FALSE, ${sendGranted}, 0)
        ON CONFLICT (user_id, email) DO UPDATE SET
          display_name = EXCLUDED.display_name,
          needs_reconnect = FALSE,
          send_enabled = CASE WHEN ${isSendGrant} THEN ${sendGranted} ELSE google_accounts.send_enabled END
      `;
    }

    const response = NextResponse.redirect(`${origin}/?linkedAccount=${encodeURIComponent(verified.email)}`);
    clearOAuthCookie(response, isHttps);
    metric("mailmind.auth.callback", 1, { outcome: tx.mode === "link" ? "linked" : "gmail_granted" });
    return withNoStore(response);
  } catch {
    metric("mailmind.auth.callback", 1, { outcome: "error" });
    return redirectWithAuthError(origin, "callback_error", isHttps);
  }
}
