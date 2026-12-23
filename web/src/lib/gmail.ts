interface GmailHeader {
  name?: string;
  value?: string;
}

interface GmailPayload {
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { data?: string; attachmentId?: string; size?: number };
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

// Scan all non-trash, non-spam mail (Primary, Updates, Promotions, Social, Forums, Archived, Sent).
export const GMAIL_ALL_MAIL_QUERY = "-in:trash -in:spam";
// Bound initial sync to recent 30 days so large mailboxes finish in ~15-30 seconds instead of scanning years of old mail.
export const GMAIL_INITIAL_SYNC_QUERY = "newer_than:30d -in:trash -in:spam";
// Bound cron fallback scan (when historyId is missing or expired) to the last 7 days.
export const GMAIL_CRON_FALLBACK_QUERY = "newer_than:7d -in:trash -in:spam";
const SAFE_PAGE_TOKEN = /^[a-zA-Z0-9_-]{1,256}$/;

export interface PdfAttachmentRef {
  attachmentId: string;
  filename: string;
  size: number;
}

export interface FetchedGmailMessage {
  externalId: string;
  messageId: string;
  sender: string;
  subject: string;
  body: string;
  snippet: string;
  receivedAtMillis: number;
  labels: string[];
  isBulk?: boolean;
  pdfAttachments?: PdfAttachmentRef[];
}

export interface GmailPageResult {
  messages: FetchedGmailMessage[];
  nextPageToken: string | null;
  resultSizeEstimate: number;
}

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
    if (reasons.has("dailyLimitExceeded")) {
      return "GMAIL_HTTP_403_DAILY_QUOTA";
    }
    if (reasons.has("rateLimitExceeded") || reasons.has("userRateLimitExceeded")) {
      return "GMAIL_HTTP_429";
    }
  } catch {
    // Ignore non-JSON error body; fall through to generic 403 marker.
  }
  return "GMAIL_HTTP_403";
}

async function gmailFetchWithBackoff<T>(url: string, accessToken: string): Promise<T> {
  let delayMs = 1000;
  // Keep server retries brief so the client countdown loop handles longer cooldowns cleanly without timing out.
  for (let attempt = 0; attempt <= 2; attempt++) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store"
    });
    if (res.ok) {
      return (await res.json()) as T;
    }
    if (res.status === 403) {
      const code = await classifyGmail403(res);
      if (code === "GMAIL_HTTP_429" && attempt < 2) {
        const waitMs = Math.min(delayMs + Math.floor(Math.random() * 300), 4000);
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        delayMs *= 2;
        continue;
      }
      throw new Error(code);
    }
    if ((res.status === 429 || res.status === 503 || res.status === 502) && attempt < 2) {
      const retryAfter = Number(res.headers.get("retry-after") ?? "0");
      const waitMs = retryAfter > 0 ? Math.min(retryAfter * 1000, 4000) : Math.min(delayMs + Math.floor(Math.random() * 300), 4000);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      delayMs *= 2;
      continue;
    }
    throw new Error(`GMAIL_HTTP_${res.status}`);
  }
  throw new Error("GMAIL_HTTP_429");
}

function decodeBase64Url(data: string): string {
  const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(normalized, "base64").toString("utf8");
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&(zwnj|zwj|lrm|rlm|shy|ensp|emsp|thinsp);/gi, " ")
    // Strip invisible email preheader padding chars (BOM, CGJ, zero-width, figure spaces, soft hyphens).
    .replace(/[\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202F\u2060-\u206F\uFEFF]+/g, " ")
    .replace(/[\u00A0\u2000-\u200A\u205F\u3000]/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function stripHtml(html: string): string {
  const withoutTags = html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/?(br|p|div|li|tr|h[1-6])[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeHtmlEntities(withoutTags)
    .replace(/\n{3,}/g, "\n\n")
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

function findPdfAttachments(payload: GmailPayload | undefined, out: PdfAttachmentRef[] = []): PdfAttachmentRef[] {
  if (!payload || out.length >= 2) return out;
  const filename = (payload.filename ?? "").trim();
  const mime = (payload.mimeType ?? "").toLowerCase();
  const isPdf = mime === "application/pdf" || filename.toLowerCase().endsWith(".pdf");
  const attId = payload.body?.attachmentId?.trim();
  const size = Number(payload.body?.size ?? 0);
  if (isPdf && attId && size > 0 && size <= 2 * 1024 * 1024) {
    out.push({ attachmentId: attId, filename: filename.slice(0, 120) || "attachment.pdf", size });
  }
  if (payload.parts) {
    for (const part of payload.parts) {
      if (out.length >= 2) break;
      findPdfAttachments(part, out);
    }
  }
  return out;
}

function normalizeWhitespace(input: string): string {
  return input.replace(/[ \t]+/g, " ").trim();
}

export async function fetchGmailPage(
  accessToken: string,
  options: {
    query?: string;
    pageToken?: string | null;
    maxResults?: number;
    format?: "full" | "metadata";
    includeSpamTrash?: boolean;
  } = {}
): Promise<GmailPageResult> {
  const maxResults = Math.min(100, Math.max(1, Math.trunc(options.maxResults ?? 50)));
  const format = options.format === "metadata" ? "metadata" : "full";
  const query = (options.query ?? GMAIL_ALL_MAIL_QUERY).trim();
  const pageToken = options.pageToken?.trim() ?? "";

  const params = new URLSearchParams({ maxResults: String(maxResults) });
  if (query) {
    params.set("q", query);
  }
  if (options.includeSpamTrash) {
    params.set("includeSpamTrash", "true");
  }
  if (pageToken && SAFE_PAGE_TOKEN.test(pageToken)) {
    params.set("pageToken", pageToken);
  }

  const listUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages?${params.toString()}`;
  const list = await gmailFetchWithBackoff<{
    messages?: Array<{ id: string; threadId?: string }>;
    nextPageToken?: string;
    resultSizeEstimate?: number;
  }>(listUrl, accessToken);

  const refs = (list.messages ?? []).filter((r) => Boolean(r.id));
  const messages: FetchedGmailMessage[] = [];
  // Keep concurrency gentle to stay comfortably under Gmail's 250 quota units/sec per user.
  const BATCH_SIZE = format === "metadata" ? 5 : 2;

  for (let i = 0; i < refs.length; i += BATCH_SIZE) {
    if (i > 0) {
      await new Promise((resolve) => setTimeout(resolve, format === "metadata" ? 120 : 300));
    }
    const slice = refs.slice(i, i + BATCH_SIZE);
    const batch = await Promise.all(
      slice.map(async (ref) => {
        const msgParams =
          format === "metadata"
            ? "format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=List-Unsubscribe&metadataHeaders=Precedence&metadataHeaders=Auto-Submitted"
            : "format=full";
        const msgUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(ref.id)}?${msgParams}`;
        const msg = await gmailFetchWithBackoff<GmailMessage>(msgUrl, accessToken);
        const headers = msg.payload?.headers ?? [];
        const headerVal = (name: string) =>
          headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value?.trim() ?? "";

        const snippet = normalizeWhitespace(decodeHtmlEntities(msg.snippet ?? ""));
        let body = snippet;
        if (format === "full") {
          const plain = findPart(msg.payload, "text/plain");
          const html = plain ? "" : findPart(msg.payload, "text/html");
          body = plain ? decodeHtmlEntities(plain) : (html ? stripHtml(html) : snippet);
        }

        const internalDate = Number(msg.internalDate ?? "0");
        const externalId = (msg.threadId || msg.id).trim();
        const listUnsubscribe = headerVal("List-Unsubscribe");
        const precedence = headerVal("Precedence").toLowerCase();
        const autoSubmitted = headerVal("Auto-Submitted").toLowerCase();
        const isBulk = Boolean(
          listUnsubscribe ||
          precedence === "bulk" ||
          precedence === "list" ||
          precedence === "junk" ||
          (autoSubmitted && autoSubmitted !== "no")
        );
        return {
          externalId,
          messageId: msg.id,
          sender: headerVal("From"),
          subject: headerVal("Subject"),
          body,
          snippet,
          receivedAtMillis: internalDate > 0 ? internalDate : Date.now(),
          labels: msg.labelIds ?? [],
          isBulk,
          pdfAttachments: format === "full" ? findPdfAttachments(msg.payload) : []
        };
      })
    );
    messages.push(...batch);
  }

  return {
    messages,
    nextPageToken: list.nextPageToken && SAFE_PAGE_TOKEN.test(list.nextPageToken) ? list.nextPageToken : null,
    resultSizeEstimate: Number(list.resultSizeEstimate ?? messages.length)
  };
}

function stripLeakedCss(text: string): string {
  let out = text;
  // Remove leading/trailing @media blocks and nested CSS rules sometimes dumped into text/plain fallbacks (e.g. Knock/Vercel).
  out = out.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/gi, " ");
  out = out.replace(/(?:^|\n)\s*(?::root|[.#][a-zA-Z0-9_-]+|[a-z]+\.[a-zA-Z0-9_-]+|html|body|ul|ol|li|pre|code|td|th|tr|table|h[1-6]|p|a)(?:\s*,\s*[^{}\n]+)*\s*\{[^{}]*\}/g, "\n");
  // Drop leftover lines that look purely like CSS declarations or selector braces.
  const lines = out.split(/\r?\n/);
  const cleaned: string[] = [];
  let inCssBlock = false;
  for (const line of lines) {
    const t = line.trim();
    if (!inCssBlock && /^(?::root|@media|@keyframes|@[a-z-]+|[.#][a-zA-Z0-9_-]+|td\[|a\.|code\.)/i.test(t) && t.includes("{")) {
      inCssBlock = !t.includes("}");
      continue;
    }
    if (inCssBlock) {
      if (t.includes("}")) inCssBlock = false;
      continue;
    }
    if (/^\s*[\w-]+\s*:\s*[^;]+;\s*(?:\})?$/.test(t) && !/^https?:/i.test(t) && !/^(location|time|browser|ip|from|to|date|subject):/i.test(t)) {
      continue;
    }
    cleaned.push(line);
  }
  return cleaned.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function sanitizeEmailHtml(rawHtml: string): string {
  // Bound payload before regex passes to prevent CPU exhaustion on oversized HTML mail.
  let html = rawHtml.length > 250_000 ? rawHtml.slice(0, 250_000) : rawHtml;

  // Multi-pass stripping closes nested tag bypasses (e.g. <scr<script>ipt>).
  const blockedTags = /<(script|style|iframe|object|embed|applet|frame|frameset|form|input|button|textarea|select|meta|link|base|noscript|svg|math)[^>]*>[\s\S]*?<\/\1>/gi;
  const blockedVoidTags = /<(script|style|iframe|object|embed|applet|frame|frameset|form|input|button|textarea|select|meta|link|base|noscript|svg|math)[^>]*\/?>/gi;
  for (let pass = 0; pass < 3; pass++) {
    const next = html.replace(blockedTags, "").replace(blockedVoidTags, "");
    if (next === html) break;
    html = next;
  }

  // Strip HTML comments (prevents conditional/IE or parser-differential payloads).
  html = html.replace(/<!--[\s\S]*?-->/g, "");

  // Strip all inline event handlers (quoted, single-quoted, or unquoted).
  for (let pass = 0; pass < 2; pass++) {
    html = html.replace(/\s+on[a-z0-9_-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  }

  // Neutralize dangerous URI schemes including HTML-entity-obfuscated javascript:/vbscript:/data:text/html.
  html = html.replace(/\s+(href|src|action|formaction|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi, (match, attr: string, dq?: string, sq?: string, uq?: string) => {
    const rawVal = (dq ?? sq ?? uq ?? "").trim();
    const decoded = decodeHtmlEntities(rawVal).replace(/[\u0000-\u0020]+/g, "").toLowerCase();
    const lowerAttr = attr.toLowerCase();
    if (lowerAttr === "href") {
      if (decoded.startsWith("https://") || decoded.startsWith("http://") || decoded.startsWith("mailto:")) {
        return ` ${lowerAttr}="${rawVal.replace(/"/g, "&quot;")}"`;
      }
      return "";
    }
    if (lowerAttr === "src") {
      if (decoded.startsWith("https://") || decoded.startsWith("data:image/png;") || decoded.startsWith("data:image/jpeg;") || decoded.startsWith("data:image/gif;") || decoded.startsWith("data:image/webp;")) {
        return ` ${lowerAttr}="${rawVal.replace(/"/g, "&quot;")}"`;
      }
      return "";
    }
    return "";
  });

  // Always enforce safe external link attributes on every anchor tag.
  html = html.replace(/<a\b([^>]*)>/gi, (_m, attrs: string) => {
    const cleaned = attrs
      .replace(/\s+target\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      .replace(/\s+rel\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
    return `<a${cleaned} target="_blank" rel="noopener noreferrer">`;
  });

  const innerCsp =
    "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; font-src https: data:; base-uri 'none'; form-action 'none';";
  const baseCss =
    "body{margin:0;padding:18px 20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;line-height:1.5;color:#171717;background:#ffffff;word-wrap:break-word;}img{max-width:100%;height:auto;}table{max-width:100%;}pre{white-space:pre-wrap;overflow-x:auto;}a{color:#2563eb;}";

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${innerCsp}"><base target="_blank"><style>${baseCss}</style></head><body>${html}</body></html>`;
}

export interface GmailFullDetail {
  threadId: string;
  messageId: string;
  rfc822MessageId: string;
  sender: string;
  to: string;
  subject: string;
  receivedAtMillis: number;
  labels: string[];
  body: string;
  htmlBody: string | null;
  messageCount: number;
}

const SAFE_GMAIL_ENTITY_ID = /^[a-zA-Z0-9_-]{6,64}$/;

function parseMessageDetail(msg: GmailMessage, messageCount = 1): GmailFullDetail {
  const headers = msg.payload?.headers ?? [];
  const headerVal = (name: string) =>
    headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value?.trim() ?? "";

  const snippet = normalizeWhitespace(decodeHtmlEntities(msg.snippet ?? ""));
  const plain = findPart(msg.payload, "text/plain");
  const rawHtml = findPart(msg.payload, "text/html");
  const cleanedPlain = plain ? stripLeakedCss(decodeHtmlEntities(plain)) : "";
  const strippedHtml = rawHtml ? stripHtml(rawHtml) : "";
  const rawBody = cleanedPlain || strippedHtml || snippet;
  const body = rawBody.length > 30_000 ? `${rawBody.slice(0, 30_000)}\n\n…(truncated — click Open in Gmail for full message)` : rawBody;
  const htmlBody = rawHtml ? sanitizeEmailHtml(rawHtml) : null;
  const internalDate = Number(msg.internalDate ?? "0");
  return {
    threadId: (msg.threadId || msg.id).trim(),
    messageId: msg.id,
    rfc822MessageId: headerVal("Message-ID") || headerVal("Message-Id"),
    sender: headerVal("From"),
    to: headerVal("To"),
    subject: headerVal("Subject") || "(No subject)",
    receivedAtMillis: internalDate > 0 ? internalDate : Date.now(),
    labels: msg.labelIds ?? [],
    body,
    htmlBody,
    messageCount
  };
}

// Fetches the exact Gmail thread (or falls back to single message ID) on demand.
// Full email text is returned directly to the authenticated user over no-store HTTPS and never saved to DB.
export async function fetchGmailThreadOrMessage(
  accessToken: string,
  id: string
): Promise<GmailFullDetail | null> {
  const cleanId = id.trim();
  if (!SAFE_GMAIL_ENTITY_ID.test(cleanId)) {
    return null;
  }
  try {
    const threadUrl = `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(cleanId)}?format=full`;
    const thread = await gmailFetchWithBackoff<{ id?: string; messages?: GmailMessage[] }>(threadUrl, accessToken);
    const msgs = thread.messages ?? [];
    if (msgs.length > 0) {
      // Always sort chronologically so we return the newest (current) message in the thread.
      const sorted = [...msgs].sort((a, b) => Number(a.internalDate ?? 0) - Number(b.internalDate ?? 0));
      const latest = sorted[sorted.length - 1];
      return parseMessageDetail(latest, sorted.length);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (!message.includes("GMAIL_HTTP_404")) {
      throw err;
    }
  }

  try {
    const msgUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(cleanId)}?format=full`;
    const msg = await gmailFetchWithBackoff<GmailMessage>(msgUrl, accessToken);
    return parseMessageDetail(msg, 1);
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (message.includes("GMAIL_HTTP_404")) {
      return null;
    }
    throw err;
  }
}

export async function fetchGmailAttachmentBytes(
  accessToken: string,
  messageId: string,
  attachmentId: string
): Promise<Buffer | null> {
  if (!SAFE_GMAIL_ENTITY_ID.test(messageId.trim())) return null;
  const url = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId.trim())}/attachments/${encodeURIComponent(attachmentId.trim())}`;
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store"
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { data?: string; size?: number };
    if (!data.data || Number(data.size ?? 0) > 2 * 1024 * 1024) return null;
    const normalized = data.data.replace(/-/g, "+").replace(/_/g, "/");
    return Buffer.from(normalized, "base64");
  } catch {
    return null;
  }
}

export async function sendGmailReply(
  accessToken: string,
  input: {
    to: string;
    subject: string;
    body: string;
    threadId?: string;
    inReplyTo?: string;
  }
): Promise<{ id: string; threadId?: string }> {
  const safeTo = input.to.replace(/[\r\n]+/g, "").trim();
  const safeSubject = (input.subject.toLowerCase().startsWith("re:") ? input.subject : `Re: ${input.subject}`)
    .replace(/[\r\n]+/g, " ")
    .trim();
  const headers = [
    `To: ${safeTo}`,
    `Subject: ${safeSubject}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"'
  ];
  if (input.inReplyTo) {
    const cleanRef = input.inReplyTo.replace(/[\r\n\0]+/g, "").trim().slice(0, 250);
    if (/^<[^<>\s]+@[^<>\s]+>$/.test(cleanRef) || /^[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+$/.test(cleanRef)) {
      headers.push(`In-Reply-To: ${cleanRef}`);
      headers.push(`References: ${cleanRef}`);
    }
  }
  const rawMessage = `${headers.join("\r\n")}\r\n\r\n${input.body.trim()}`;
  const encoded = Buffer.from(rawMessage, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      raw: encoded,
      ...(input.threadId ? { threadId: input.threadId } : {})
    }),
    cache: "no-store"
  });
  if (!res.ok) {
    throw new Error(`GMAIL_SEND_HTTP_${res.status}`);
  }
  return (await res.json()) as { id: string; threadId?: string };
}

/**
 * Headers-first Gmail scan: fetches metadata/headers first, skips obvious bulk
 * promos/newsletters without downloading full bodies, and fetches full payloads
 * only for likely task/alert candidates.
 */
export async function fetchGmailPageSmart(
  accessToken: string,
  options: {
    query?: string;
    pageToken?: string | null;
    maxResults?: number;
  } = {}
): Promise<GmailPageResult> {
  const metaPage = await fetchGmailPage(accessToken, {
    query: options.query,
    pageToken: options.pageToken,
    maxResults: options.maxResults,
    format: "metadata"
  });

  const needsFull = metaPage.messages.filter((m) => {
    const isPromo =
      m.labels.includes("CATEGORY_PROMOTIONS") ||
      m.labels.includes("CATEGORY_SOCIAL") ||
      m.labels.includes("CATEGORY_FORUMS");
    const subjAndSnip = `${m.subject} ${m.snippet}`;
    const looksLikeHighValue =
      /\b(security|sign[- ]?in|password|interview|shortlisted|offer|hall ticket|admit card|exam|assignment|assessment|deadline|submit|due|bill|invoice|fee|emi|payment|pnr|ticket|boarding|delivery|arriving|register|apply|scholarship|round|extended|postponed|cancelled|canceled)\b/i.test(
        subjAndSnip
      );
    if (isPromo && !looksLikeHighValue) return false;
    return looksLikeHighValue || m.labels.includes("IMPORTANT") || m.labels.includes("STARRED") || !m.isBulk;
  });

  const fullById = new Map<string, FetchedGmailMessage>();
  const BATCH_SIZE = 3;
  for (let i = 0; i < needsFull.length; i += BATCH_SIZE) {
    if (i > 0) await new Promise((r) => setTimeout(r, 150));
    const slice = needsFull.slice(i, i + BATCH_SIZE);
    const loaded = await Promise.all(
      slice.map(async (item) => {
        try {
          const msgUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(item.messageId)}?format=full`;
          const msg = await gmailFetchWithBackoff<GmailMessage>(msgUrl, accessToken);
          const headers = msg.payload?.headers ?? [];
          const headerVal = (name: string) =>
            headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value?.trim() ?? "";
          const snippet = normalizeWhitespace(decodeHtmlEntities(msg.snippet ?? ""));
          const plain = findPart(msg.payload, "text/plain");
          const html = plain ? "" : findPart(msg.payload, "text/html");
          const body = plain ? decodeHtmlEntities(plain) : (html ? stripHtml(html) : snippet);
          const listUnsubscribe = headerVal("List-Unsubscribe");
          const precedence = headerVal("Precedence").toLowerCase();
          const autoSubmitted = headerVal("Auto-Submitted").toLowerCase();
          return {
            ...item,
            body,
            snippet,
            labels: msg.labelIds ?? item.labels,
            isBulk: Boolean(
              listUnsubscribe ||
              precedence === "bulk" ||
              precedence === "list" ||
              precedence === "junk" ||
              (autoSubmitted && autoSubmitted !== "no")
            ),
            pdfAttachments: findPdfAttachments(msg.payload)
          } as FetchedGmailMessage;
        } catch {
          return item;
        }
      })
    );
    for (const full of loaded) fullById.set(full.messageId, full);
  }

  return {
    messages: metaPage.messages.map((m) => fullById.get(m.messageId) ?? m),
    nextPageToken: metaPage.nextPageToken,
    resultSizeEstimate: metaPage.resultSizeEstimate
  };
}

export async function getGmailProfileHistoryId(accessToken: string): Promise<string | null> {
  try {
    const profile = await gmailFetchWithBackoff<{ historyId?: string | number }>(
      "https://gmail.googleapis.com/gmail/v1/users/me/profile",
      accessToken
    );
    const id = String(profile.historyId ?? "").trim();
    return /^\d{1,32}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export async function watchGmailInbox(
  accessToken: string,
  topicName: string
): Promise<{ historyId: string; expiration: number }> {
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/watch", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      topicName,
      labelIds: ["INBOX"]
    }),
    cache: "no-store"
  });
  if (!res.ok) {
    throw new Error(`GMAIL_WATCH_HTTP_${res.status}`);
  }
  const data = (await res.json()) as { historyId?: string; expiration?: string | number };
  return {
    historyId: String(data.historyId ?? ""),
    expiration: Number(data.expiration ?? 0)
  };
}

export async function fetchGmailHistoryAddedMessages(
  accessToken: string,
  startHistoryId: string
): Promise<{ messages: FetchedGmailMessage[]; latestHistoryId: string; expired: boolean }> {
  const params = new URLSearchParams({
    startHistoryId: startHistoryId.trim(),
    historyTypes: "messageAdded",
    maxResults: "50"
  });
  const url = `https://gmail.googleapis.com/gmail/v1/users/me/history?${params.toString()}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store"
  });
  if (res.status === 404) {
    return { messages: [], latestHistoryId: "", expired: true };
  }
  if (!res.ok) {
    throw new Error(`GMAIL_HISTORY_HTTP_${res.status}`);
  }
  const data = (await res.json()) as {
    historyId?: string;
    history?: Array<{ messagesAdded?: Array<{ message?: { id?: string; threadId?: string } }> }>;
  };

  const seenIds = new Set<string>();
  const addedIds: string[] = [];
  for (const h of data.history ?? []) {
    for (const added of h.messagesAdded ?? []) {
      const id = added.message?.id?.trim();
      if (id && !seenIds.has(id) && SAFE_GMAIL_ENTITY_ID.test(id)) {
        seenIds.add(id);
        addedIds.push(id);
      }
    }
  }

  const messages: FetchedGmailMessage[] = [];
  for (const id of addedIds.slice(0, 15)) {
    try {
      const msgUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=full`;
      const msg = await gmailFetchWithBackoff<GmailMessage>(msgUrl, accessToken);
      const headers = msg.payload?.headers ?? [];
      const headerVal = (name: string) =>
        headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value?.trim() ?? "";
      const snippet = normalizeWhitespace(decodeHtmlEntities(msg.snippet ?? ""));
      const plain = findPart(msg.payload, "text/plain");
      const html = plain ? "" : findPart(msg.payload, "text/html");
      const body = plain ? decodeHtmlEntities(plain) : (html ? stripHtml(html) : snippet);
      const listUnsubscribe = headerVal("List-Unsubscribe");
      const precedence = headerVal("Precedence").toLowerCase();
      const autoSubmitted = headerVal("Auto-Submitted").toLowerCase();
      messages.push({
        externalId: (msg.threadId || msg.id).trim(),
        messageId: msg.id,
        sender: headerVal("From"),
        subject: headerVal("Subject"),
        body,
        snippet,
        receivedAtMillis: Number(msg.internalDate ?? "0") || Date.now(),
        labels: msg.labelIds ?? [],
        isBulk: Boolean(
          listUnsubscribe ||
          precedence === "bulk" ||
          precedence === "list" ||
          precedence === "junk" ||
          (autoSubmitted && autoSubmitted !== "no")
        )
      });
    } catch {
      // Skip deleted/transient message fetch errors safely.
    }
  }

  return {
    messages,
    latestHistoryId: String(data.historyId ?? startHistoryId),
    expired: false
  };
}
