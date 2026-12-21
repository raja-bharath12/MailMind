interface GmailHeader {
  name?: string;
  value?: string;
}

interface GmailPayload {
  mimeType?: string;
  headers?: GmailHeader[];
  body?: { data?: string };
  parts?: GmailPayload[];
}

interface GmailMessage {
  id: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailPayload;
}

const GMAIL_INITIAL_QUERY = "newer_than:30d -in:trash -in:spam -category:promotions -category:social";

export async function refreshGoogleAccessToken(refreshToken: string): Promise<string> {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not configured");
  }
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token"
  });
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    cache: "no-store"
  });
  if (!res.ok) {
    throw new Error(`TOKEN_REFRESH_FAILED_${res.status}`);
  }
  const data = (await res.json()) as { access_token?: string };
  if (!data.access_token) {
    throw new Error("TOKEN_REFRESH_EMPTY");
  }
  return data.access_token;
}

async function classifyGmail403(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as {
      error?: {
        status?: string;
        errors?: Array<{ reason?: string }>;
        details?: Array<{ reason?: string }>;
      };
    };
    const reasons = new Set<string>();
    if (data.error?.status) reasons.add(data.error.status);
    for (const e of data.error?.errors ?? []) {
      if (e.reason) reasons.add(e.reason);
    }
    for (const d of data.error?.details ?? []) {
      if (d.reason) reasons.add(d.reason);
    }
    if (reasons.has("accessNotConfigured") || reasons.has("SERVICE_DISABLED")) {
      return "GMAIL_HTTP_403_API_DISABLED";
    }
    if (reasons.has("insufficientPermissions") || reasons.has("ACCESS_TOKEN_SCOPE_INSUFFICIENT")) {
      return "GMAIL_HTTP_403_SCOPE_MISSING";
    }
    if (reasons.has("rateLimitExceeded") || reasons.has("userRateLimitExceeded") || reasons.has("dailyLimitExceeded")) {
      return "GMAIL_HTTP_429";
    }
  } catch {
    // Ignore non-JSON error body; fall through to generic 403 marker.
  }
  return "GMAIL_HTTP_403";
}

async function gmailFetchWithBackoff<T>(url: string, accessToken: string): Promise<T> {
  let delayMs = 500;
  for (let attempt = 0; attempt <= 3; attempt++) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store"
    });
    if (res.ok) {
      return (await res.json()) as T;
    }
    if ((res.status === 429 || res.status === 503 || res.status === 502) && attempt < 3) {
      const retryAfter = Number(res.headers.get("retry-after") ?? "0");
      const waitMs = retryAfter > 0 ? Math.min(retryAfter * 1000, 8000) : Math.min(delayMs, 8000);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      delayMs *= 2;
      continue;
    }
    if (res.status === 403) {
      throw new Error(await classifyGmail403(res));
    }
    throw new Error(`GMAIL_HTTP_${res.status}`);
  }
  throw new Error("GMAIL_HTTP_429");
}

function decodeBase64Url(data: string): string {
  const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(normalized, "base64").toString("utf8");
}

function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/?(br|p|div|li|tr|h[1-6])[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function findPart(payload: GmailPayload | undefined, targetMime: string): string {
  if (!payload) return "";
  if (payload.mimeType?.toLowerCase().startsWith(targetMime) && payload.body?.data) {
    const decoded = decodeBase64Url(payload.body.data).trim();
    if (decoded) return decoded;
  }
  if (payload.parts) {
    for (const part of payload.parts) {
      const found = findPart(part, targetMime);
      if (found) return found;
    }
  }
  return "";
}

export async function fetchRecentGmailMessages(accessToken: string, maxResults = 35) {
  const listUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(
    GMAIL_INITIAL_QUERY
  )}&maxResults=${maxResults}`;
  const list = await gmailFetchWithBackoff<{ messages?: Array<{ id: string }> }>(listUrl, accessToken);
  const refs = (list.messages ?? []).filter((r) => Boolean(r.id));
  const results: Array<{
    externalId: string;
    sender: string;
    subject: string;
    body: string;
    receivedAtMillis: number;
    labels: string[];
  }> = [];

  const BATCH_SIZE = 5;
  for (let i = 0; i < refs.length; i += BATCH_SIZE) {
    const slice = refs.slice(i, i + BATCH_SIZE);
    const batch = await Promise.all(
      slice.map(async (ref) => {
        const msgUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(ref.id)}?format=full`;
        const msg = await gmailFetchWithBackoff<GmailMessage>(msgUrl, accessToken);
        const headers = msg.payload?.headers ?? [];
        const headerVal = (name: string) =>
          headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value?.trim() ?? "";

        const plain = findPart(msg.payload, "text/plain");
        const html = plain ? "" : findPart(msg.payload, "text/html");
        const body = plain || (html ? stripHtml(html) : (msg.snippet ?? ""));
        const internalDate = Number(msg.internalDate ?? "0");
        // Use threadId so Gmail web deep links (#all/<threadId>) open the exact conversation reliably.
        const externalId = (msg.threadId || msg.id).trim();
        return {
          externalId,
          sender: headerVal("From"),
          subject: headerVal("Subject"),
          body,
          receivedAtMillis: internalDate > 0 ? internalDate : Date.now(),
          labels: msg.labelIds ?? []
        };
      })
    );
    results.push(...batch);
  }
  return results;
}
