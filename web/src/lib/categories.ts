export type CategoryGroup = "work" | "billing" | "other";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const BILLING_OVERDUE_WINDOW_MS = 7 * DAY_MS;

const BILLING_PATTERN =
  /\b(bill|billing|invoice|payment|pay now|fee|fees|emi|renewal|renew|subscription|receipt|rent|recharge|statement|premium|electricity|insurance|auto-debit|membership|due amount|plan expires|ending soon|ends soon)\b/i;

const WORK_PATTERN =
  /\b(job|intern|internship|hiring|work|project|client|office|task|deadline|submit|submission|report|college|placement|exam|assessment|quiz|assignment|hackathon|offer|hr|coding|interview|meeting|workshop|webinar|fest|competition|contest|challenge|register|registration|apply|application)\b/i;

export function getCategoryGroup(
  taskCategory: string,
  title: string,
  subject = "",
  sourceSentence = ""
): CategoryGroup {
  const cat = taskCategory.toUpperCase();
  const text = `${title} ${subject} ${sourceSentence}`;
  if (cat === "PAYMENT" || BILLING_PATTERN.test(text)) {
    return "billing";
  }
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
 * - Billing: keep present, future, and up to 7 days past due (with daily overdue alerts).
 * - Work / Other (events, assessments, interviews, etc.): keep present and future only.
 */
export function shouldKeepActiveReminder(
  group: CategoryGroup,
  deadlineMillis: number,
  nowMillis: number,
  tzOffsetMinutes = 0
): boolean {
  const todayStart = startOfDayWithOffset(nowMillis, tzOffsetMinutes);
  if (group === "billing") {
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
