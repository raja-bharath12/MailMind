import { NextRequest } from "next/server";
import { extractSenderDisplay } from "@/lib/analyzer";
import { authenticateRequest } from "@/lib/auth";
import { buildTokenAad, decryptToken } from "@/lib/crypto";
import { getSql } from "@/lib/db";
import { fetchGmailPage, GMAIL_ALL_MAIL_QUERY, refreshGoogleAccessToken } from "@/lib/gmail";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore } from "@/lib/security";

function classifyError(error: unknown): string {
  const msg = error instanceof Error ? error.message : "";
  if (msg.includes("GMAIL_HTTP_403_API_DISABLED")) return "gmail_api_disabled";
  if (msg.includes("GMAIL_HTTP_403_SCOPE_MISSING")) return "gmail_scope_missing";
  if (msg.includes("GMAIL_HTTP_403")) return "gmail_api_forbidden";
  if (msg.includes("GMAIL_HTTP_401")) return "token_expired";
  if (msg.includes("GMAIL_HTTP_429")) return "rate_limited";
  if (msg.includes("TOKEN_REFRESH_FAILED")) return "token_refresh_failed";
  return "sync_failed";
}

export async function GET(request: NextRequest) {
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }

  const rl = checkRateLimit("mail_list", user.id, 40, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded", errorCode: "rate_limited" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  const sql = getSql();
  const accounts = (await sql`
    SELECT id, email, display_name, refresh_token_encrypted
    FROM google_accounts
    WHERE user_id = ${user.id} AND enabled = TRUE
    ORDER BY id ASC
  `) as Array<{ id: number; email: string; display_name: string; refresh_token_encrypted: string | null }>;

  if (accounts.length === 0) {
    return jsonNoStore({ ok: false, errorCode: "no_connected_account", messages: [], accounts: [], nextPageToken: null, resultSizeEstimate: 0 });
  }

  const requestedAccountId = Number(request.nextUrl.searchParams.get("accountId") ?? "0");
  const account = accounts.find((a) => Number(a.id) === requestedAccountId) ?? accounts[0];

  if (!account.refresh_token_encrypted) {
    return jsonNoStore({
      ok: false,
      errorCode: "missing_refresh_token",
      messages: [],
      accounts: accounts.map((a) => ({ id: Number(a.id), email: a.email, displayName: a.display_name })),
      selectedAccountId: Number(account.id),
      nextPageToken: null,
      resultSizeEstimate: 0
    }, { status: 401 });
  }

  const rawQ = (request.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 120);
  const includeAll = request.nextUrl.searchParams.get("includeAll") === "1";
  const pageToken = request.nextUrl.searchParams.get("pageToken")?.trim() ?? null;
  const query = includeAll
    ? (rawQ || "in:anywhere")
    : (rawQ ? `${rawQ} ${GMAIL_ALL_MAIL_QUERY}` : GMAIL_ALL_MAIL_QUERY);

  try {
    const aad = buildTokenAad(user.id, account.email);
    const { plaintext: refreshToken } = decryptToken(account.refresh_token_encrypted, aad);
    const accessToken = await refreshGoogleAccessToken(refreshToken);

    // Fetch metadata + Gmail snippet live (full email bodies are never stored in the database).
    const page = await fetchGmailPage(accessToken, {
      query,
      pageToken,
      maxResults: 50,
      format: "metadata",
      includeSpamTrash: includeAll
    });

    const reminderRows = (await sql`
      SELECT id, external_id
      FROM reminders
      WHERE user_id = ${user.id}
        AND source_type = 'EMAIL'
        AND source_id = ${account.email}
        AND status != 'DISMISSED'
    `) as Array<{ id: number; external_id: string }>;
    const reminderMap = new Map(reminderRows.map((r) => [r.external_id, Number(r.id)]));

    return jsonNoStore({
      ok: true,
      errorCode: null,
      accountEmail: account.email,
      selectedAccountId: Number(account.id),
      accounts: accounts.map((a) => ({ id: Number(a.id), email: a.email, displayName: a.display_name })),
      nextPageToken: page.nextPageToken,
      resultSizeEstimate: page.resultSizeEstimate,
      messages: page.messages.map((m) => ({
        externalId: m.externalId,
        accountEmail: account.email,
        sender: extractSenderDisplay(m.sender),
        subject: m.subject || "(No subject)",
        snippet: m.snippet,
        receivedAtMillis: m.receivedAtMillis,
        labels: m.labels,
        reminderId: reminderMap.get(m.externalId) ?? null
      }))
    });
  } catch (err) {
    const code = classifyError(err);
    return jsonNoStore({
      ok: false,
      errorCode: code,
      messages: [],
      accounts: accounts.map((a) => ({ id: Number(a.id), email: a.email, displayName: a.display_name })),
      selectedAccountId: Number(account.id),
      nextPageToken: null,
      resultSizeEstimate: 0
    }, { status: code === "rate_limited" ? 429 : 502 });
  }
}
