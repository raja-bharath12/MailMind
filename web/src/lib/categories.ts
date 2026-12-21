export type CategoryGroup = "work" | "billing" | "security" | "other";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const BILLING_OVERDUE_WINDOW_MS = 7 * DAY_MS;

const SECURITY_PATTERN =
  /\b(security alert|critical security|new sign[- ]?in|new login|unrecognized device|unusual sign[- ]?in|suspicious activity|password changed|password was changed|password reset|2[- ]?step verification|two[- ]?factor|recovery email|recovery phone|app password|account locked|account suspended|unauthorized|fraud alert|suspicious transaction|new device signed in|third[- ]?party access)\b/i;

const PAYMENT_EBILL_PATTERN =
  /\b(bill|ebill|e-bill|e bill|electricity|water bill|gas bill|broadband|wifi|billing|invoice|payment|pay now|fee|fees|emi|renewal|renew|subscription|receipt|rent|recharge|statement|premium|insurance|auto-debit|membership|due amount|plan expires|ending soon|ends soon|credit card|upi|tneb|bescom|msedcl)\b/i;

const DELIVERY_PATTERN =
  /\b(delivery|out for delivery|delivered|shipment|shipped|dispatch|dispatched|courier|parcel|package|arriving today|arriving tomorrow|expected delivery|order arriving|ekart|bluedart|delhivery|dtdc|tracking|amazon|flipkart|myntra|meesho|ajio)\b/i;

const BUS_BOOKING_PATTERN =
  /\b(bus|bus booking|bus ticket|redbus|abhibus|ksrtc|tnstc|apsrtc|boarding|boarding point|departure|pnr|e-ticket|eticket|ticket confirmed|journey|travel|train|flight|seat no|check-in)\b/i;

const WORK_PATTERN =
  /\b(job|intern|internship|hiring|work|project|client|office|task|deadline|submit|submission|report|college|placement|exam|assessment|quiz|assignment|hackathon|offer|hr|coding|interview|meeting|workshop|webinar|fest|competition|contest|challenge|register|registration|apply|application)\b/i;

export function isSecurityAlertText(taskCategory: string, title: string, subject = "", sourceSentence = ""): boolean {
  if (taskCategory.toUpperCase() === "SECURITY") return true;
  return SECURITY_PATTERN.test(`${title} ${subject} ${sourceSentence}`);
}

// Alerts use a day-before advance notice for payment, e-bill, delivery, and bus/travel bookings.
export function isDayBeforeAlertCandidate(
  taskCategory: string,
  title: string,
  subject = "",
  sourceSentence = ""
): boolean {
  const cat = taskCategory.toUpperCase();
  const text = `${title} ${subject} ${sourceSentence}`;
  return (
    cat === "PAYMENT" ||
    PAYMENT_EBILL_PATTERN.test(text) ||
    DELIVERY_PATTERN.test(text) ||
    BUS_BOOKING_PATTERN.test(text)
  );
}

export function getBillingSubLabel(
  title: string,
  subject = "",
  sourceSentence = ""
): "Bus Booking" | "Delivery" | "E-bill / Payment" {
  const text = `${title} ${subject} ${sourceSentence}`;
  if (BUS_BOOKING_PATTERN.test(text)) return "Bus Booking";
  if (DELIVERY_PATTERN.test(text)) return "Delivery";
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

export function clampTzOffset(raw: unknown): number {
  const n = Number(raw ?? 0);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-840, Math.min(840, Math.trunc(n)));
}

// getTimezoneOffset() is minutes behind UTC (e.g. -330 for IST UTC+5:30).
export function shiftedDate(ms: number, tzOffsetMinutes: number): Date {
  return new Date(ms - tzOffsetMinutes * 60_000);
}

export function toYmdWithOffset(ms: number, tzOffsetMinutes: number): string {
  const d = shiftedDate(ms, tzOffsetMinutes);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

export function startOfDayWithOffset(ms: number, tzOffsetMinutes: number): number {
  const d = shiftedDate(ms, tzOffsetMinutes);
  const utcMidnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return utcMidnight + tzOffsetMinutes * 60_000;
}

/**
 * Retention policy:
 * - Security Alerts: keep recent 7 days + today (high urgency even without a due date).
 * - Billing / E-bill / Delivery / Bus booking: keep present, future, and up to 7 days past due (with daily overdue alerts).
 * - Work / Other (events, assessments, interviews, etc.): keep present and future only.
 */
export function shouldKeepActiveReminder(
  group: CategoryGroup,
  deadlineMillis: number,
  nowMillis: number,
  tzOffsetMinutes = 0
): boolean {
  const todayStart = startOfDayWithOffset(nowMillis, tzOffsetMinutes);
  if (group === "billing" || group === "security") {
    return deadlineMillis >= todayStart - BILLING_OVERDUE_WINDOW_MS;
  }
  return deadlineMillis >= todayStart;
}

export function getBillingDaysOverdue(
  deadlineMillis: number,
  nowMillis: number,
  tzOffsetMinutes = 0
): number {
  const todayStart = startOfDayWithOffset(nowMillis, tzOffsetMinutes);
  const dueDayStart = startOfDayWithOffset(deadlineMillis, tzOffsetMinutes);
  if (dueDayStart >= todayStart) return 0;
  return Math.max(1, Math.round((todayStart - dueDayStart) / DAY_MS));
}

export function shouldShowInAlerts(
  taskCategory: string,
  title: string,
  subject: string,
  deadlineMillis: number,
  nowMillis: number,
  tzOffsetMinutes = 0
): boolean {
  const todayStart = startOfDayWithOffset(nowMillis, tzOffsetMinutes);
  const todayYmd = toYmdWithOffset(nowMillis, tzOffsetMinutes);
  const tomorrowYmd = toYmdWithOffset(todayStart + DAY_MS, tzOffsetMinutes);
  const dueYmd = toYmdWithOffset(deadlineMillis, tzOffsetMinutes);

  // 1. Always show recent security warnings (last 7 days + today).
  if (isSecurityAlertText(taskCategory, title, subject, "")) {
    return deadlineMillis >= todayStart - BILLING_OVERDUE_WINDOW_MS;
  }

  // 2. Always show current-date due mail.
  if (dueYmd === todayYmd) return true;

  // 3. Show day-before (tomorrow) and up to 7-day overdue items for payment, e-bill, delivery, and bus booking.
  if (isDayBeforeAlertCandidate(taskCategory, title, subject, "")) {
    if (dueYmd === tomorrowYmd) return true;
    if (deadlineMillis < todayStart && deadlineMillis >= todayStart - BILLING_OVERDUE_WINDOW_MS) {
      return true;
    }
  }
  return false;
}

function extractAmount(text: string): string | null {
  const m = text.match(/(?:₹|rs\.?\s*|inr\s*|\$|usd\s*)\s?\d[\d,]*(?:\.\d{1,2})?/i);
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
    [/\bgoogle\b/i, "Google"],
    [/\bgithub\b/i, "GitHub"],
    [/\bchatgpt|openai\b/i, "OpenAI"]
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
    if (sub === "Bus Booking") {
      return `Bus / travel ticket${brand ? ` · ${brand}` : ""}`;
    }
    if (sub === "Delivery") {
      return `Check delivery${brand ? ` · ${brand}` : ""}${amount ? ` (${amount})` : ""}`;
    }
    return `${amount ? `Pay ${amount}` : "Payment / E-bill due"}${brand ? ` · ${brand}` : ""}`;
  }
  if (taskCategory === "INTERVIEW") return "Prepare & attend interview";
  if (taskCategory === "ASSESSMENT") return "Complete assessment / exam";
  if (taskCategory === "MEETING") return "Join scheduled meeting";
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
