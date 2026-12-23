import {
  DAY_MS,
  formatYmdInZone,
  getDayIndexInZone,
  normalizeTimeZone,
  startOfDayInZone
} from "./timezone";
import type { Priority, StudentTag, TaskCategory } from "./types";

export { DAY_MS };
export const BILLING_OVERDUE_WINDOW_MS = 7 * DAY_MS;

const SECURITY_PATTERN =
  /\b(security alert|critical security|new sign[- ]?in|new login|unrecognized device|unusual sign[- ]?in|suspicious activity|password changed|password was changed|password reset|2[- ]?step verification|two[- ]?factor|recovery email|recovery phone|app password|account locked|account suspended|unauthorized|fraud alert|suspicious transaction|new device signed in|third[- ]?party access)\b/i;

const BILL_CORE_PATTERN =
  /\b(bill|e-?bill|electricity|water bill|gas bill|broadband|wifi bill|billing|invoice|payment|pay now|fee|fees|emi|renewal|renew|subscription|rent|recharge|statement|premium|insurance|auto[- ]?debit|credit card|tuition|tneb|bescom|msedcl|due amount|amount due|total due)\b/i;

const BILL_DUE_PHRASE_PATTERN =
  /\b(due date|due by|due on|pay by|pay before|amount due|total due|bill due|bill generated|last date to pay|payment due|overdue|auto[- ]?debit on|renew by|renews on|billing date)\b/i;

const CURRENCY_AMOUNT_PATTERN =
  /(?:₹|rs\.?\s*|inr\s*|\$|usd\s*)\s?\d[\d,]*(?:\.\d{1,2})?/i;

const DELIVERY_PATTERN =
  /\b(out for delivery|arriving today|arriving tomorrow|expected delivery|order arriving|delivery scheduled|order shipped|order dispatched|your order|package arriving|parcel arriving|tracking number|tracking id|ekart|bluedart|delhivery|dtdc)\b/i;

const BUS_BOOKING_PATTERN =
  /\b(bus booking|bus ticket|redbus|abhibus|ksrtc|tnstc|apsrtc|boarding point|departure|pnr|e-?ticket|ticket confirmed|seat no|boarding time|flight confirmed|train ticket|check-?in opens)\b/i;

const WORK_PATTERN =
  /\b(job|intern|internship|hiring|work|project|client|office|task|deadline|submit|submission|report|college|placement|exam|assessment|quiz|assignment|hackathon|offer letter|shortlisted|hr round|coding test|online test|interview|meeting|workshop|viva|lab record|midterm|final exam|register|registration|apply|application|scholarship|fellowship|admission|counseling|standup|sprint|semester|coursework|nptel|coursera)\b/i;

const STUDY_PATTERN =
  /\b(assignment|lab|lab record|record|exam|midterm|final exam|quiz|test|viva|hall ticket|admit card|assessment|coding test|online test|hackathon|ideathon|datathon|ctf|coursework|semester|faculty|professor|college|university|campus|student|nptel|coursera|mooc|workshop|seminar|thesis|dissertation|submission|submit|project report|homework|syllabus)\b/i;

const WORK_FOCUS_PATTERN =
  /\b(interview|hr round|screening|technical round|placement|intern|internship|hiring|job|shortlisted|offer letter|recruiter|careers|client|office|meeting|standup|project review|sprint|deliverable|manager|team sync|unstop|linkedin jobs|naukri)\b/i;

const APPLICATION_PATTERN =
  /\b(apply|application|register|registration|enroll|enrollment|admission|counseling|scholarship|fellowship|grant|form|portal|nomination|passport|visa|aadhaar|pan card|kyc|verification|last date to apply|applications? close|registration closes|submit form)\b/i;

export function isSecurityAlertText(taskCategory: string, title: string, subject = "", sourceSentence = ""): boolean {
  if (taskCategory.toUpperCase() === "SECURITY") return true;
  return SECURITY_PATTERN.test(`${title} ${subject} ${sourceSentence}`);
}

export function hasCurrencyAmount(text: string): boolean {
  return CURRENCY_AMOUNT_PATTERN.test(text);
}

/**
 * Strict bill detection: requires explicit bill/payment words AND either
 * a currency amount OR a payment due-date phrase.
 * Prevents "internship offer expires soon" from being labeled an overdue E-bill.
 */
export function isStrictBillText(title: string, subject = "", sourceSentence = ""): boolean {
  const text = `${title} ${subject} ${sourceSentence}`;
  if (!BILL_CORE_PATTERN.test(text)) return false;
  return hasCurrencyAmount(text) || BILL_DUE_PHRASE_PATTERN.test(text);
}

export function isDeliveryAlertText(title: string, subject = "", sourceSentence = ""): boolean {
  return DELIVERY_PATTERN.test(`${title} ${subject} ${sourceSentence}`);
}

export function isBusBookingAlertText(title: string, subject = "", sourceSentence = ""): boolean {
  return BUS_BOOKING_PATTERN.test(`${title} ${subject} ${sourceSentence}`);
}

// Day-before advance notice applies strictly to confirmed bills, real deliveries, and bus/travel bookings.
export function isDayBeforeAlertCandidate(
  taskCategory: string,
  title: string,
  subject = "",
  sourceSentence = ""
): boolean {
  const cat = taskCategory.toUpperCase();
  if (isSecurityAlertText(cat, title, subject, sourceSentence)) return false;
  if (isBusBookingAlertText(title, subject, sourceSentence)) return true;
  if (isDeliveryAlertText(title, subject, sourceSentence)) return true;
  if (isStrictBillText(title, subject, sourceSentence)) return true;
  return false;
}

export function isWorkStudyOrAppText(
  taskCategory: string,
  title: string,
  subject = "",
  sourceSentence = ""
): boolean {
  const cat = taskCategory.toUpperCase();
  if (cat === "ASSESSMENT" || cat === "INTERVIEW" || cat === "MEETING") return true;
  const text = `${title} ${subject} ${sourceSentence}`;
  return STUDY_PATTERN.test(text) || WORK_FOCUS_PATTERN.test(text) || APPLICATION_PATTERN.test(text);
}

export function getBillingSubLabel(
  title: string,
  subject = "",
  sourceSentence = ""
): "Bus Booking" | "Delivery" | "E-bill / Payment" {
  if (isBusBookingAlertText(title, subject, sourceSentence)) return "Bus Booking";
  if (isDeliveryAlertText(title, subject, sourceSentence)) return "Delivery";
  return "E-bill / Payment";
}

export function getCategoryGroup(
  taskCategory: string,
  title: string,
  subject = "",
  sourceSentence = ""
): CategoryGroup {
  if (isSecurityAlertText(taskCategory, title, subject, sourceSentence)) {
    return "security";
  }
  if (isDayBeforeAlertCandidate(taskCategory, title, subject, sourceSentence)) {
    return "billing";
  }
  const cat = taskCategory.toUpperCase();
  const text = `${title} ${subject} ${sourceSentence}`;
  if (cat === "ASSESSMENT" || cat === "INTERVIEW" || cat === "MEETING" || WORK_PATTERN.test(text)) {
    return "work";
  }
  return "other";
}

export function matchesStudentTag(
  item: { taskCategory: string; title: string; subject: string; sourceSentence: string },
  tag: StudentTag
): boolean {
  if (tag === "ALL") return true;
  const text = `${item.title} ${item.subject} ${item.sourceSentence}`.toLowerCase();
  if (tag === "BILLS") {
    return getCategoryGroup(item.taskCategory, item.title, item.subject, item.sourceSentence) === "billing";
  }
  if (tag === "WORK") {
    return item.taskCategory === "INTERVIEW" || item.taskCategory === "MEETING" || WORK_FOCUS_PATTERN.test(text);
  }
  if (tag === "STUDY") {
    return item.taskCategory === "ASSESSMENT" || STUDY_PATTERN.test(text);
  }
  if (tag === "APPLICATIONS") {
    return APPLICATION_PATTERN.test(text);
  }
  if (tag === "ASSIGNMENTS") {
    return /\b(assignment|lab|lab record|record|submission|submit|project report|homework|coursework)\b/.test(text);
  }
  if (tag === "EXAMS") {
    return item.taskCategory === "ASSESSMENT" || /\b(exam|midterm|quiz|test|viva|hall ticket|semester|assessment)\b/.test(text);
  }
  if (tag === "PLACEMENTS") {
    return item.taskCategory === "INTERVIEW" || /\b(interview|placement|intern|internship|shortlisted|hr round|coding test|online test|offer letter|drive|unstop)\b/.test(text);
  }
  if (tag === "HACKATHONS") {
    return /\b(hackathon|ideathon|datathon|ctf|competition|coding challenge)\b/.test(text);
  }
  return true;
}

export function clampTzOffset(raw: unknown): number {
  const n = Number(raw ?? 0);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-840, Math.min(840, Math.trunc(n)));
}

export function shiftedDate(ms: number, tzOffsetMinutes: number): Date {
  return new Date(ms - tzOffsetMinutes * 60_000);
}

export function toYmdWithOffset(ms: number, tzOffsetMinutes: number, timeZone?: string): string {
  if (timeZone) {
    return formatYmdInZone(ms, normalizeTimeZone(timeZone, tzOffsetMinutes), tzOffsetMinutes);
  }
  const d = shiftedDate(ms, tzOffsetMinutes);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

export function startOfDayWithOffset(ms: number, tzOffsetMinutes: number, timeZone?: string): number {
  if (timeZone) {
    return startOfDayInZone(ms, normalizeTimeZone(timeZone, tzOffsetMinutes), tzOffsetMinutes);
  }
  const d = shiftedDate(ms, tzOffsetMinutes);
  const utcMidnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return utcMidnight + tzOffsetMinutes * 60_000;
}

export function getDayPartsCompat(ms: number, tzOffsetMinutes: number, timeZone?: string): { day: number; monthIndex: number } {
  if (timeZone) {
    return getDayIndexInZone(ms, normalizeTimeZone(timeZone, tzOffsetMinutes), tzOffsetMinutes);
  }
  const d = shiftedDate(ms, tzOffsetMinutes);
  return { day: d.getUTCDate(), monthIndex: d.getUTCMonth() };
}

/**
 * Recalculates urgency dynamically relative to "now" so priorities rise automatically
 * as deadlines approach instead of staying frozen at sync time.
 */
export function computeDynamicPriority(
  deadlineMillis: number,
  nowMillis: number,
  options: {
    taskCategory?: string;
    baseBoost?: number;
    timeZone?: string;
    tzOffsetMinutes?: number;
  } = {}
): { score: number; priority: Priority } {
  if (options.taskCategory === "SECURITY") {
    return { score: 98, priority: "HIGH" };
  }
  const remaining = deadlineMillis - nowMillis;
  const boost = Math.max(0, Math.min(25, Math.trunc(options.baseBoost ?? 0)));
  const tzOffset = options.tzOffsetMinutes ?? 0;
  const todayStart = startOfDayWithOffset(nowMillis, tzOffset, options.timeZone);
  const isOverdue = remaining < 0 || deadlineMillis < todayStart;

  if (isOverdue) {
    const score = Math.min(100, 85 + boost);
    return { score, priority: "HIGH" };
  }
  const urgency =
    remaining <= DAY_MS ? 65
      : remaining <= 2 * DAY_MS ? 50
        : remaining <= 4 * DAY_MS ? 38
          : remaining <= 7 * DAY_MS ? 26
            : 12;
  const score = Math.min(100, Math.max(0, urgency + boost));
  const priority: Priority = score >= 70 ? "HIGH" : score >= 40 ? "MEDIUM" : "LOW";
  return { score, priority };
}

export type CategoryGroup = "work" | "billing" | "security" | "other";

export function shouldKeepActiveReminder(
  group: CategoryGroup,
  deadlineMillis: number,
  nowMillis: number,
  tzOffsetMinutes = 0,
  timeZone?: string
): boolean {
  const todayStart = startOfDayWithOffset(nowMillis, tzOffsetMinutes, timeZone);
  if (group === "billing" || group === "security") {
    return deadlineMillis >= todayStart - BILLING_OVERDUE_WINDOW_MS;
  }
  return deadlineMillis >= todayStart;
}

export function getBillingDaysOverdue(
  deadlineMillis: number,
  nowMillis: number,
  tzOffsetMinutes = 0,
  timeZone?: string
): number {
  const todayStart = startOfDayWithOffset(nowMillis, tzOffsetMinutes, timeZone);
  const dueDayStart = startOfDayWithOffset(deadlineMillis, tzOffsetMinutes, timeZone);
  if (dueDayStart >= todayStart) return 0;
  return Math.max(1, Math.round((todayStart - dueDayStart) / DAY_MS));
}

export function shouldShowInAlerts(
  taskCategory: string,
  title: string,
  subject: string,
  deadlineMillis: number,
  nowMillis: number,
  tzOffsetMinutes = 0,
  timeZone?: string
): boolean {
  const todayStart = startOfDayWithOffset(nowMillis, tzOffsetMinutes, timeZone);
  const todayYmd = toYmdWithOffset(nowMillis, tzOffsetMinutes, timeZone);
  const tomorrowYmd = toYmdWithOffset(todayStart + DAY_MS, tzOffsetMinutes, timeZone);
  const dueYmd = toYmdWithOffset(deadlineMillis, tzOffsetMinutes, timeZone);

  if (isSecurityAlertText(taskCategory, title, subject, "")) {
    return deadlineMillis >= todayStart - BILLING_OVERDUE_WINDOW_MS;
  }
  if (dueYmd === todayYmd) return true;
  if (isDayBeforeAlertCandidate(taskCategory, title, subject, "")) {
    if (dueYmd === tomorrowYmd) return true;
    if (deadlineMillis < todayStart && deadlineMillis >= todayStart - BILLING_OVERDUE_WINDOW_MS) {
      return true;
    }
  }
  return false;
}

export function extractAmount(text: string): string | null {
  const m = text.match(CURRENCY_AMOUNT_PATTERN);
  return m ? m[0].replace(/\s+/g, " ").trim() : null;
}

function extractBrand(text: string): string | null {
  const brands: Array<[RegExp, string]> = [
    [/\bamazon\b/i, "Amazon"],
    [/\bflipkart\b/i, "Flipkart"],
    [/\bmyntra\b/i, "Myntra"],
    [/\bmeesho\b/i, "Meesho"],
    [/\bajio\b/i, "Ajio"],
    [/\bredbus\b/i, "RedBus"],
    [/\babhibus\b/i, "AbhiBus"],
    [/\bksrtc\b/i, "KSRTC"],
    [/\btnstc\b/i, "TNSTC"],
    [/\bapsrtc\b/i, "APSRTC"],
    [/\btneb\b/i, "TNEB"],
    [/\bbescom\b/i, "BESCOM"],
    [/\bunstop\b/i, "Unstop"],
    [/\bgoogle\b/i, "Google"],
    [/\bgithub\b/i, "GitHub"],
    [/\bopenai|chatgpt\b/i, "OpenAI"]
  ];
  for (const [re, name] of brands) {
    if (re.test(text)) return name;
  }
  return null;
}

export function buildActionSummary(
  taskCategory: string,
  title: string,
  sender: string,
  sourceSentence: string
): string {
  const combined = `${title} ${sender} ${sourceSentence}`;
  const amount = extractAmount(combined);
  const brand = extractBrand(combined);
  const group = getCategoryGroup(taskCategory, title, "", sourceSentence);

  if (group === "security") {
    return `Review security alert${brand ? ` · ${brand}` : sender ? ` · ${sender}` : ""}`;
  }
  if (group === "billing") {
    const sub = getBillingSubLabel(title, "", sourceSentence);
    if (sub === "Bus Booking") return `Bus / travel ticket${brand ? ` · ${brand}` : ""}`;
    if (sub === "Delivery") return `Check delivery${brand ? ` · ${brand}` : ""}${amount ? ` (${amount})` : ""}`;
    return `${amount ? amount : "Payment due"}${brand ? ` · ${brand}` : ""}`;
  }
  if (taskCategory === "INTERVIEW") return `Interview${brand ? ` · ${brand}` : ""}`;
  if (taskCategory === "ASSESSMENT") return `Assessment / exam${brand ? ` · ${brand}` : ""}`;
  if (taskCategory === "MEETING") return "Scheduled meeting";
  return "";
}

const STOP_WORDS = new Set([
  "the", "and", "for", "your", "with", "from", "this", "that", "reminder",
  "final", "urgent", "notice", "re", "fwd", "alert", "email", "mail", "due", "date"
]);

function titleTokens(title: string): Set<string> {
  return new Set(
    title
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !STOP_WORDS.has(t))
  );
}

function tokenSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const t of a) {
    if (b.has(t)) shared++;
  }
  return shared / Math.max(1, Math.min(a.size, b.size));
}

export function mergeDuplicateItems<T extends {
  id: number;
  title: string;
  sender: string;
  taskCategory: string;
  subject: string;
  sourceSentence: string;
  deadlineMillis: number;
  score: number;
  status: string;
}>(items: T[]): Array<T & { mergedCount: number }> {
  const result: Array<{ item: T & { mergedCount: number }; tokens: Set<string>; group: CategoryGroup }> = [];
  const sorted = [...items].sort((a, b) => b.score - a.score || a.deadlineMillis - b.deadlineMillis);

  for (const item of sorted) {
    const tokens = titleTokens(item.title);
    const group = getCategoryGroup(item.taskCategory, item.title, item.subject, item.sourceSentence);
    const dup = result.find((existing) => {
      if (existing.group !== group || existing.item.status !== item.status) return false;
      const closeInTime = Math.abs(existing.item.deadlineMillis - item.deadlineMillis) <= 36 * 60 * 60 * 1000;
      if (!closeInTime) return false;
      return tokenSimilarity(existing.tokens, tokens) >= 0.65;
    });

    if (dup) {
      dup.item.mergedCount += 1;
    } else {
      result.push({ item: { ...item, mergedCount: 0 }, tokens, group });
    }
  }

  return result.map((entry) => entry.item);
}

export function extractSenderKey(rawSender: string): string {
  const trimmed = rawSender.trim().toLowerCase();
  const match = trimmed.match(/<([^>]+)>/);
  const email = (match ? match[1] : trimmed).replace(/^["']+|["']+$/g, "").trim();
  return email.slice(0, 120);
}
