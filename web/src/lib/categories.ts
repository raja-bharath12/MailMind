export type CategoryGroup = "work" | "billing" | "other";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const BILLING_OVERDUE_WINDOW_MS = 7 * DAY_MS;

const PAYMENT_EBILL_PATTERN =
  /\b(bill|ebill|e-bill|e bill|electricity|water bill|gas bill|broadband|wifi|billing|invoice|payment|pay now|fee|fees|emi|renewal|renew|subscription|receipt|rent|recharge|statement|premium|insurance|auto-debit|membership|due amount|plan expires|ending soon|ends soon|credit card|upi|tneb|bescom|msedcl)\b/i;

const DELIVERY_PATTERN =
  /\b(delivery|out for delivery|delivered|shipment|shipped|dispatch|dispatched|courier|parcel|package|arriving today|arriving tomorrow|expected delivery|order arriving|ekart|bluedart|delhivery|dtdc|tracking|amazon|flipkart|myntra|meesho|ajio)\b/i;

const BUS_BOOKING_PATTERN =
  /\b(bus|bus booking|bus ticket|redbus|abhibus|ksrtc|tnstc|apsrtc|boarding|boarding point|departure|pnr|e-ticket|eticket|ticket confirmed|journey|travel|train|flight|seat no|check-in)\b/i;

const WORK_PATTERN =
  /\b(job|intern|internship|hiring|work|project|client|office|task|deadline|submit|submission|report|college|placement|exam|assessment|quiz|assignment|hackathon|offer|hr|coding|interview|meeting|workshop|webinar|fest|competition|contest|challenge|register|registration|apply|application)\b/i;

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

  // 1. Always show current-date due mail.
  if (dueYmd === todayYmd) return true;

  // 2. Show day-before (tomorrow) and up to 7-day overdue items for payment, e-bill, delivery, and bus booking.
  if (isDayBeforeAlertCandidate(taskCategory, title, subject, "")) {
    if (dueYmd === tomorrowYmd) return true;
    if (deadlineMillis < todayStart && deadlineMillis >= todayStart - BILLING_OVERDUE_WINDOW_MS) {
      return true;
    }
  }
  return false;
}
