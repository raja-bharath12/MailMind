import { DAY_MS } from "@/lib/categories";
import { formatYmdInZone, getZonedParts, normalizeTimeZone, startOfDayInZone } from "@/lib/timezone";
import type { ReminderDTO, SessionUser } from "@/lib/types";

export const CAT_LABELS: Record<string, string> = {
  ASSESSMENT: "Assessment",
  INTERVIEW: "Interview",
  PAYMENT: "Bill",
  MEETING: "Meeting",
  SECURITY: "Security",
  IMPORTANT_WORK: "Task"
};

export const DISPLAY_LABELS = new Set([
  "INBOX", "IMPORTANT", "STARRED", "SENT", "UNREAD",
  "CATEGORY_PERSONAL", "CATEGORY_UPDATES", "CATEGORY_PROMOTIONS",
  "CATEGORY_SOCIAL", "CATEGORY_FORUMS", "TRASH", "SPAM"
]);

export const GMAIL_API_LIBRARY_URL = process.env.NEXT_PUBLIC_GCP_PROJECT_ID
  ? `https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=${encodeURIComponent(process.env.NEXT_PUBLIC_GCP_PROJECT_ID)}`
  : "https://console.cloud.google.com/apis/library/gmail.googleapis.com";

export const SYNC_ERROR_COPY: Record<string, string> = {
  gmail_api_disabled:
    "Gmail API is not enabled in Google Cloud yet. Click Enable Gmail API, turn it on, wait 30 seconds, then tap Retry.",
  gmail_scope_missing:
    "Read-only Gmail permission was not granted. Click Reconnect, tap Continue on Google's screen, and check the Gmail access box.",
  gmail_daily_quota:
    "Google's daily Gmail API quota for this project was reached. Your existing reminders are safe — try again after the quota resets.",
  gmail_api_forbidden:
    "Gmail API access was denied. Enable the Gmail API in Google Cloud or click Reconnect and allow read-only Gmail access.",
  app_rate_limited: "Too many sync clicks in a row. Please wait a minute and tap Continue sync.",
  missing_refresh_token: "Reconnect your Google account so MailMind can read your recent emails.",
  token_refresh_failed: "Your Google session expired. Please reconnect your account.",
  token_expired: "Your Google access expired. Please reconnect your account.",
  rate_limited: "Gmail rate limit reached. Please wait a moment and try syncing again.",
  no_connected_account: "No Google account is connected yet. Connect Gmail to find your deadlines.",
  sync_failed: "Could not sync Gmail right now. Please try again."
};

export function getBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function cleanDisplayText(input: string): string {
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
    .replace(/[\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202F\u2060-\u206F\uFEFF]+/g, " ")
    .replace(/[\u00A0\u2000-\u200A\u205F\u3000]/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function getGmailUrl(sourceType: string, sourceId: string, externalId: string): string | null {
  if (sourceType !== "EMAIL") return null;
  const cleanId = externalId.trim();
  if (!/^[a-zA-Z0-9_-]{6,64}$/.test(cleanId)) return null;
  const email = sourceId.trim();
  const authParam = email && email.includes("@")
    ? `?authuser=${encodeURIComponent(email)}&nocheckbrowser`
    : "?nocheckbrowser";
  return `https://mail.google.com/mail/${authParam}#all/${encodeURIComponent(cleanId)}`;
}

export function formatGmailLabel(label: string): string {
  return label.replace("CATEGORY_", "").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

export function colorIntToHex(color?: number): string {
  if (!color || !Number.isFinite(color)) return "#3B5BDB";
  return `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;
}

export function emailInitial(name: string, email: string): string {
  const s = (name || email || "U").trim();
  return s ? s[0].toUpperCase() : "U";
}

export function toYmd(ms: number, timeZone = getBrowserTimeZone()): string {
  return formatYmdInZone(ms, normalizeTimeZone(timeZone));
}

export function fmtTime(ms: number, timeZone = getBrowserTimeZone()): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: normalizeTimeZone(timeZone),
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  }).format(new Date(ms));
}

export function fmtShortDate(ms: number, timeZone = getBrowserTimeZone()): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: normalizeTimeZone(timeZone),
    day: "numeric",
    month: "short"
  }).format(new Date(ms));
}

export function fmtDateOrDateTime(ms: number, hasTime: boolean, timeZone = getBrowserTimeZone()): string {
  if (!hasTime) return fmtShortDate(ms, timeZone);
  return `${fmtShortDate(ms, timeZone)}, ${fmtTime(ms, timeZone)}`;
}

export function fmtWeekdayDate(ms: number, timeZone = getBrowserTimeZone()): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: normalizeTimeZone(timeZone),
    weekday: "short",
    day: "numeric"
  }).format(new Date(ms));
}

export function fmtTodayHeader(now: number, timeZone = getBrowserTimeZone()): string {
  const safeTz = normalizeTimeZone(timeZone);
  const p = getZonedParts(now, safeTz);
  const month = new Intl.DateTimeFormat("en-US", { timeZone: safeTz, month: "long" }).format(new Date(now));
  return `Today, ${p.day} ${month}`;
}

export function fmtRowDateColumn(
  r: Pick<ReminderDTO, "deadlineMillis" | "hasTime">,
  now: number,
  timeZone = getBrowserTimeZone()
): { text: string; tone: "overdue" | "today" | "week" } {
  const safeTz = normalizeTimeZone(timeZone);
  const todayStart = startOfDayInZone(now, safeTz);
  const todayYmd = formatYmdInZone(now, safeTz);
  const dueYmd = formatYmdInZone(r.deadlineMillis, safeTz);

  if (r.deadlineMillis < todayStart || (r.hasTime && r.deadlineMillis < now)) {
    return { text: fmtShortDate(r.deadlineMillis, safeTz), tone: "overdue" };
  }
  if (dueYmd === todayYmd) {
    return { text: r.hasTime ? fmtTime(r.deadlineMillis, safeTz).replace(":00 ", " ") : "Today", tone: "today" };
  }
  return { text: fmtWeekdayDate(r.deadlineMillis, safeTz), tone: "week" };
}

export function fmtHeroEyebrow(
  r: Pick<ReminderDTO, "deadlineMillis" | "hasTime">,
  now: number,
  timeZone = getBrowserTimeZone()
): string {
  const safeTz = normalizeTimeZone(timeZone);
  const todayStart = startOfDayInZone(now, safeTz);
  const todayYmd = formatYmdInZone(now, safeTz);
  const tomorrowYmd = formatYmdInZone(todayStart + DAY_MS, safeTz);
  const dueYmd = formatYmdInZone(r.deadlineMillis, safeTz);

  if (r.deadlineMillis < now && r.hasTime) {
    return `Overdue · was due ${fmtDateOrDateTime(r.deadlineMillis, r.hasTime, safeTz)}`;
  }
  if (r.deadlineMillis < todayStart) {
    return `Overdue · due ${fmtShortDate(r.deadlineMillis, safeTz)}`;
  }
  if (dueYmd === todayYmd) {
    return r.hasTime
      ? `Next deadline, today at ${fmtTime(r.deadlineMillis, safeTz)}`
      : "Next deadline, due today";
  }
  if (dueYmd === tomorrowYmd) {
    return r.hasTime
      ? `Next deadline, tomorrow at ${fmtTime(r.deadlineMillis, safeTz)}`
      : "Next deadline, due tomorrow";
  }
  return `Next deadline, ${fmtDateOrDateTime(r.deadlineMillis, r.hasTime, safeTz)}`;
}

export function fmtLastSynced(lastSyncedAt: number, now: number): string {
  if (lastSyncedAt <= 0) return "Not synced yet.";
  const diffMs = Math.max(0, now - lastSyncedAt);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "Last synced just now.";
  if (mins < 60) return `Last synced ${mins} minute${mins === 1 ? "" : "s"} ago.`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Last synced ${hours} hour${hours === 1 ? "" : "s"} ago.`;
  return `Last synced ${fmtShortDate(lastSyncedAt)}.`;
}

export function shortAccountLabel(sourceType: string, sourceId: string, primaryEmail: string): string {
  if (sourceType === "MANUAL") return "Manual";
  if (sourceType === "SMS") return "SMS";
  if (!sourceId) return "Mail";
  if (primaryEmail && sourceId.toLowerCase() === primaryEmail.toLowerCase()) return "Personal";
  if (/\.edu|\.ac\.|college|student|univ/i.test(sourceId)) return "College";
  const local = sourceId.split("@")[0] ?? sourceId;
  return local.length > 14 ? `${local.slice(0, 12)}…` : local;
}

export function userInitialOf(user: SessionUser): string {
  const source = (user.displayName || user.email || "U").trim();
  return source ? source[0].toUpperCase() : "U";
}

export function detectMobileBrowser(): boolean {
  if (typeof window === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia("(max-width: 760px) and (pointer: coarse)").matches;
  }
  return false;
}

export function toDateTimeInputValue(ms: number, timeZone = getBrowserTimeZone()): string {
  const p = getZonedParts(ms, normalizeTimeZone(timeZone));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

export function toDateInputValue(ms: number, timeZone = getBrowserTimeZone()): string {
  return formatYmdInZone(ms, normalizeTimeZone(timeZone));
}

const DATE_HIGHLIGHT_REGEX =
  /(\b(?:today|tonight|tomorrow|by eod|end of (?:the )?day)\b|\b(?:next|this|on|by|before)\s+(?:sunday|sun|monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat)\b|\b20\d{2}-(?:0?[1-9]|1[0-2])-(?:0?[1-9]|[12]\d|3[01])\b|\b(?:0?[1-9]|[12]\d|3[01])[\/.\-](?:0?[1-9]|1[0-2])(?:[\/.\-]\d{2,4})?\b|\b(?:jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+20\d{2})?(?:[,\s]+\d{1,2}(?::[0-5]\d)?\s*(?:am|pm))?\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)(?:,?\s+20\d{2})?(?:[,\s]+\d{1,2}(?::[0-5]\d)?\s*(?:am|pm))?\b|\b(?:1[0-2]|0?[1-9])(?::[0-5]\d)?\s*(?:am|pm)\b)/gi;

export function splitHighlightParts(sentence: string): Array<{ text: string; highlight: boolean }> {
  const cleaned = cleanDisplayText(sentence);
  if (!cleaned) return [];
  const parts: Array<{ text: string; highlight: boolean }> = [];
  let lastIndex = 0;
  DATE_HIGHLIGHT_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DATE_HIGHLIGHT_REGEX.exec(cleaned)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ text: cleaned.slice(lastIndex, match.index), highlight: false });
    }
    parts.push({ text: match[0], highlight: true });
    lastIndex = match.index + match[0].length;
    if (match[0].length === 0) break;
  }
  if (lastIndex < cleaned.length) {
    parts.push({ text: cleaned.slice(lastIndex), highlight: false });
  }
  return parts;
}
