import {
  computeDynamicPriority,
  isBusBookingAlertText,
  isDeliveryAlertText,
  isSecurityAlertText,
  isStrictBillText,
  isWorkStudyOrAppText
} from "./categories";
import {
  addDaysToYmd,
  DAY_MS,
  getZonedParts,
  normalizeTimeZone,
  zonedDateTimeToUtcMillis
} from "./timezone";
import { extractActionChecklist, isCancellationText } from "./smart_extract";
import type { ChecklistItem, Priority, TaskCategory } from "./types";

const ACTION_PHRASE_PATTERN =
  /\b(submit(?:ted|ting)?\s+(?:by|before|on|till|until)|submission\s+(?:deadline|due|closes?|by|before|on)|pay\s+(?:by|before|on|now|within)|payment\s+(?:due|by|before)|register\s+(?:by|before|on|now|till)|registration\s+(?:closes?|ends?|deadline|due|by)|apply\s+(?:by|before|on|now|till)|applications?\s+(?:close|deadline|due)|last\s+date(?:\s+to\s+\w+)?|due\s+(?:date|by|on|before|today|tomorrow)|deadline(?:\s+is|\s*:)?|amount\s+due|total\s+due|bill\s+due|exam\s+(?:is\s+)?(?:on|at|scheduled)|viva\s+(?:is\s+)?(?:on|at|scheduled)|interview\s+(?:is\s+)?(?:on|at|scheduled)|scheduled\s+(?:for|on|at)|meeting\s+(?:is\s+)?(?:on|at|scheduled)|postponed\s+to|extended\s+(?:to|till|until)|rescheduled\s+(?:to|for|on)|renews?\s+on|renew\s+by|expires?\s+on|valid\s+(?:till|until)|out\s+for\s+delivery|arriving\s+(?:today|tomorrow|on)|expected\s+delivery|boarding\s+(?:at|time)|departure\s+(?:at|time)|complete\s+(?:by|before|on)|upload\s+(?:by|before|on)|confirm\s+(?:by|before|on)|rsvp\s+(?:by|before))\b/i;

const WEAK_ACTION_PATTERN =
  /\b(due|submit|deadline|register|apply|interview|exam|viva|assessment|quiz|assignment|meeting|appointment|payment|bill|invoice|renewal|delivery|boarding|departure|pnr|ticket|confirm|hackathon|hall ticket)\b/i;

const FUTURE_INTENT_PATTERN =
  /\b(next\s+year|upcoming|will\s+be\s+held|scheduled|renew|expires?|register|apply|submit|last\s+date|deadline|due\s+(?:by|on|date)|extended|postponed|rescheduled)\b/i;

const NEWSLETTER_DIGEST_PATTERN =
  /\b(newsletter|weekly\s+digest|daily\s+digest|monthly\s+digest|\bdigest\b|roundup|edition\s*#?\d+|issue\s*#?\d+|curated|this\s+week\s+in|this\s+month\s+in|weekly\s+update|monthly\s+recap|year\s+in\s+review|things\s+we\s+shipped|what\s+we\s+shipped|\bwe\s+shipped\b|engineering\s+blog|developer\s+digest|release\s+roundup|product\s+news|what(?:'|’)s\s+new\s+in|top\s+stories|top\s+questions|recommended\s+for\s+you|what\s+we(?:'|’)re\s+reading|blog\s+post|changelog|release\s+notes|product\s+update|introducing\b|new\s+feature|2\.0\s+is\s+here|webinar\s+replay|read\s+more|view\s+in\s+browser|quora\s+digest|medium\s+daily|substack)\b/i;

const PROMO_OFFER_PATTERN =
  /\b(\d{1,2}%\s*off|flat\s+discount|student\s+discount|discount\s+offer|special\s+offer|exclusive\s+deal|exclusive\s+offer|limited[- ]time\s+(?:offer|deal)|flash\s+sale|clearance\s+sale|black\s+friday|cyber\s+monday|save\s+\d+%?|save\s+(?:₹|rs\.?|\$)\s*\d+|upgrade\s+now|get\s+pro|refer\s+a\s+friend|giveaway|sweepstakes|win\s+(?:₹|rs\.?|\$|up\s+to)|your\s+shot\s+at|contest|promo\s+code|coupon\s+code|use\s+code|claim\s+your|student\s+offer|free\s+trial\s+offer|shop\s+now)\b/i;

const STRONG_PERSONAL_PROOF_PATTERN =
  /\b(your\s+interview|interview\s+(?:is\s+)?scheduled|you\s+(?:have\s+been|are)\s+shortlisted|shortlisted\s+for|offer\s+letter|hall\s+ticket|admit\s+card|submit\s+your|your\s+assignment|your\s+assessment|exam\s+schedule|viva\s+schedule|round\s+[12]\s+scheduled|pnr\s*[:#]?\s*[a-z0-9]{5,}|ticket\s+confirmed|boarding\s+point|out\s+for\s+delivery|order\s+(?:is\s+)?arriving|expected\s+delivery|tracking\s*(?:id|number))\b/i;

const DEADLINE_CHANGE_PATTERN =
  /\b(extended|postponed|rescheduled|preponed|revised\s+(?:date|deadline|schedule)|new\s+(?:date|deadline)|updated\s+(?:date|deadline|schedule)|moved\s+(?:from|to)|pushed\s+(?:back|to))\b/i;

const MONTH_INDEX: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12
};

const WEEKDAY_INDEX: Record<string, number> = {
  sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2,
  wednesday: 3, wed: 3, thursday: 4, thu: 4, friday: 5, fri: 5, saturday: 6, sat: 6
};

const MONTH_NAMES = "(?:jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)";

export const CONFIDENCE_AUTO_THRESHOLD = 65;
export const CONFIDENCE_REVIEW_THRESHOLD = 35;

export interface AnalyzeContext {
  timeZone?: string;
  tzOffsetMinutes?: number;
  nowMillis?: number;
}

export interface AnalyzedReminder {
  externalId: string;
  title: string;
  taskCategory: TaskCategory;
  sender: string;
  subject: string;
  sourceSentence: string;
  deadlineMillis: number;
  hasTime: boolean;
  priority: Priority;
  score: number;
  confidence: number;
  needsReview: boolean;
  reviewReason: string;
  isUnsure: boolean;
  sourceDeleted: boolean;
  isDeadlineChangeSignal: boolean;
  isCancelledSignal: boolean;
  checklist: ChecklistItem[];
}

export interface ExtractedDeadline {
  deadlineMillis: number;
  hasTime: boolean;
  sourceSentence: string;
  dateMatchText: string;
  isUnsure: boolean;
  hasActionPhrase: boolean;
  hasWeakAction: boolean;
  isAmbiguousNumeric: boolean;
}

export function classifyTaskCategory(title: string, body: string): TaskCategory {
  if (isSecurityAlertText("", title, "", body)) return "SECURITY";
  if (isBusBookingAlertText(title, "", body) || isDeliveryAlertText(title, "", body)) return "PAYMENT";
  if (isStrictBillText(title, "", body)) return "PAYMENT";
  const text = `${title} ${body}`.toLowerCase();
  if (/\b(interview|hr round|screening|placement drive|viva|round 1|round 2|shortlisted|offer letter|intern|internship)\b/.test(text)) {
    return "INTERVIEW";
  }
  if (/\b(assessment|quiz|exam|assignment|lab record|hall ticket|admit card|hackathon|coding test|online test|midterm|final exam)\b/.test(text)) {
    return "ASSESSMENT";
  }
  if (/\b(meeting|appointment|demo|standup|workshop|project review)\b/.test(text)) {
    return "MEETING";
  }
  return "IMPORTANT_WORK";
}

export function categoryLabel(category: TaskCategory): string {
  switch (category) {
    case "ASSESSMENT": return "Assessment";
    case "INTERVIEW": return "Interview";
    case "PAYMENT": return "Billing";
    case "MEETING": return "Meeting";
    case "SECURITY": return "Security Alert";
    default: return "Important Work";
  }
}

export function buildMorningMessage(category: TaskCategory, title: string, dueLabel: string): string {
  return `Good morning! Today's ${categoryLabel(category)}: "${title}" is due ${dueLabel}.`;
}

export function buildFollowupQuestion(category: TaskCategory, title: string): string {
  if (category === "ASSESSMENT") return `Did you complete the assessment: "${title}"?`;
  if (category === "INTERVIEW") return `Did you complete your interview: "${title}"?`;
  if (category === "PAYMENT") return `Did you finish the payment: "${title}"?`;
  if (category === "MEETING") return `Did you attend the meeting: "${title}"?`;
  return `Have you completed this important task: "${title}"?`;
}

export function isDeadlineExtensionText(text: string): boolean {
  return DEADLINE_CHANGE_PATTERN.test(text);
}

export function scoreKeywords(subject: string, body: string): number {
  const combined = `${subject} ${body}`;
  if (ACTION_PHRASE_PATTERN.test(combined)) return 25;
  if (WEAK_ACTION_PATTERN.test(combined)) return 10;
  return 0;
}

export function computePriority(
  deadlineMillis: number,
  nowMillis: number,
  senderScore: number,
  keywordScore: number
): { score: number; priority: Priority } {
  return computeDynamicPriority(deadlineMillis, nowMillis, {
    baseBoost: Math.round((Math.min(25, Math.max(0, senderScore)) + Math.min(25, Math.max(0, keywordScore))) / 2)
  });
}

function parseTimeHint(sentence: string): { hour: number; minute: number; hasTime: boolean } {
  const m = sentence.match(/\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(am|pm)\b/i);
  if (m) {
    let hour = Number(m[1]);
    const minute = m[2] ? Number(m[2]) : 0;
    const ampm = m[3].toLowerCase();
    if (ampm === "pm" && hour < 12) hour += 12;
    if (ampm === "am" && hour === 12) hour = 0;
    return { hour, minute, hasTime: true };
  }
  const m24 = sentence.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (m24) {
    return { hour: Number(m24[1]), minute: Number(m24[2]), hasTime: true };
  }
  if (/\bby\s+eod\b|\bend\s+of\s+(?:the\s+)?day\b|\btonight\b|\bmidnight\b/i.test(sentence)) {
    return { hour: 23, minute: 59, hasTime: false };
  }
  // When no explicit time is written, anchor to end-of-day in the user's timezone
  // and mark hasTime = false so the UI displays the date only (never a fake 10:30 PM / 5:00 PM).
  return { hour: 23, minute: 59, hasTime: false };
}

function buildLocalDateMillis(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  hasExplicitYear: boolean,
  anchorMillis: number,
  sentence: string,
  timeZone: string,
  tzOffsetMinutes: number
): number | null {
  let targetYear = year;
  let millis = zonedDateTimeToUtcMillis(targetYear, month, day, hour, minute, timeZone, tzOffsetMinutes);
  if (millis === null) return null;

  if (!hasExplicitYear && millis < anchorMillis - 7 * DAY_MS) {
    const anchorParts = getZonedParts(anchorMillis, timeZone);
    const isNearYearBoundary = anchorParts.month === 12 && month === 1;
    const hasFutureWording = FUTURE_INTENT_PATTERN.test(sentence);
    if (isNearYearBoundary || hasFutureWording) {
      targetYear += 1;
      millis = zonedDateTimeToUtcMillis(targetYear, month, day, hour, minute, timeZone, tzOffsetMinutes);
    }
  }
  return millis;
}

function parseDateInSentence(
  sentence: string,
  anchorMillis: number,
  timeZone: string,
  tzOffsetMinutes: number
): {
  deadlineMillis: number;
  hasTime: boolean;
  dateMatchText: string;
  isAmbiguousNumeric: boolean;
} | null {
  const lower = sentence.toLowerCase();
  const anchorParts = getZonedParts(anchorMillis, timeZone);
  const { hour, minute, hasTime } = parseTimeHint(sentence);

  const todayMatch = lower.match(/\b(today|tonight|by eod|end of (?:the )?day)\b/);
  if (todayMatch) {
    const millis = zonedDateTimeToUtcMillis(
      anchorParts.year,
      anchorParts.month,
      anchorParts.day,
      hour,
      minute,
      timeZone,
      tzOffsetMinutes
    );
    if (millis !== null) {
      return { deadlineMillis: millis, hasTime, dateMatchText: todayMatch[0], isAmbiguousNumeric: false };
    }
  }

  const tomorrowMatch = lower.match(/\btomorrow\b/);
  if (tomorrowMatch) {
    const next = addDaysToYmd(anchorParts.year, anchorParts.month, anchorParts.day, 1);
    const millis = zonedDateTimeToUtcMillis(next.year, next.month, next.day, hour, minute, timeZone, tzOffsetMinutes);
    if (millis !== null) {
      return { deadlineMillis: millis, hasTime, dateMatchText: tomorrowMatch[0], isAmbiguousNumeric: false };
    }
  }

  const weekdayMatch = lower.match(
    /\b(?:next|this|on|by|before)\s+(sunday|sun|monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat)\b/
  );
  if (weekdayMatch) {
    const targetDow = WEEKDAY_INDEX[weekdayMatch[1]];
    let diff = (targetDow - anchorParts.weekday + 7) % 7;
    if (diff === 0) diff = 7;
    const next = addDaysToYmd(anchorParts.year, anchorParts.month, anchorParts.day, diff);
    const millis = zonedDateTimeToUtcMillis(next.year, next.month, next.day, hour, minute, timeZone, tzOffsetMinutes);
    if (millis !== null) {
      return { deadlineMillis: millis, hasTime, dateMatchText: weekdayMatch[0], isAmbiguousNumeric: false };
    }
  }

  // ISO yyyy-mm-dd
  const iso = sentence.match(/\b(20\d{2})-(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])\b/);
  if (iso) {
    const millis = buildLocalDateMillis(
      Number(iso[1]),
      Number(iso[2]),
      Number(iso[3]),
      hour,
      minute,
      true,
      anchorMillis,
      sentence,
      timeZone,
      tzOffsetMinutes
    );
    if (millis !== null) {
      return { deadlineMillis: millis, hasTime, dateMatchText: iso[0], isAmbiguousNumeric: false };
    }
  }

  // Numeric DD/MM(/YYYY), DD-MM(/YYYY), or DD.MM(/YYYY)
  const numeric = sentence.match(/\b(0?[1-9]|[12]\d|3[01])[\/.\-](0?[1-9]|1[0-2])(?:[\/.\-](\d{2,4}))?\b/);
  if (numeric) {
    const first = Number(numeric[1]);
    const second = Number(numeric[2]);
    const hasYear = Boolean(numeric[3]);
    const yearRaw = numeric[3] ? Number(numeric[3]) : anchorParts.year;
    const year = yearRaw < 100 ? 2000 + yearRaw : yearRaw;
    const millis = buildLocalDateMillis(
      year,
      second,
      first,
      hour,
      minute,
      hasYear,
      anchorMillis,
      sentence,
      timeZone,
      tzOffsetMinutes
    );
    if (millis !== null) {
      const ambiguous = first <= 12 && second <= 12 && first !== second;
      return { deadlineMillis: millis, hasTime, dateMatchText: numeric[0], isAmbiguousNumeric: ambiguous };
    }
  }

  // Month name + day (e.g. "Dec 28", "December 28th, 2026")
  const md = sentence.match(new RegExp(`\\b(${MONTH_NAMES})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d{2}))?\\b`, "i"));
  if (md) {
    const millis = buildLocalDateMillis(
      md[3] ? Number(md[3]) : anchorParts.year,
      MONTH_INDEX[md[1].toLowerCase()],
      Number(md[2]),
      hour,
      minute,
      Boolean(md[3]),
      anchorMillis,
      sentence,
      timeZone,
      tzOffsetMinutes
    );
    if (millis !== null) {
      return { deadlineMillis: millis, hasTime, dateMatchText: md[0], isAmbiguousNumeric: false };
    }
  }

  // Day + Month name (e.g. "28 Dec", "28th December 2026")
  const dm = sentence.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_NAMES})(?:,?\\s+(20\\d{2}))?\\b`, "i"));
  if (dm) {
    const millis = buildLocalDateMillis(
      dm[3] ? Number(dm[3]) : anchorParts.year,
      MONTH_INDEX[dm[2].toLowerCase()],
      Number(dm[1]),
      hour,
      minute,
      Boolean(dm[3]),
      anchorMillis,
      sentence,
      timeZone,
      tzOffsetMinutes
    );
    if (millis !== null) {
      return { deadlineMillis: millis, hasTime, dateMatchText: dm[0], isAmbiguousNumeric: false };
    }
  }

  return null;
}

export function extractDeadline(
  subject: string,
  body: string,
  referenceMillis: number,
  context: AnalyzeContext = {}
): ExtractedDeadline | null {
  const anchor = referenceMillis > 0 ? referenceMillis : (context.nowMillis ?? Date.now());
  const tzOffset = context.tzOffsetMinutes ?? 0;
  const timeZone = normalizeTimeZone(context.timeZone, tzOffset);
  const candidates = [subject, ...body.split(/(?<=[.!?\n])\s+/)];
  let bestActionFallback: ExtractedDeadline | null = null;
  let weakFallback: ExtractedDeadline | null = null;

  for (const raw of candidates) {
    const sentence = raw.replace(/\s+/g, " ").trim();
    if (sentence.length < 4) continue;
    const parsed = parseDateInSentence(sentence, anchor, timeZone, tzOffset);
    if (!parsed) continue;
    const delta = parsed.deadlineMillis - anchor;
    if (delta < -14 * DAY_MS || delta > 365 * DAY_MS) continue;

    const trimmed = sentence.length > 200 ? `${sentence.slice(0, 199).trim()}…` : sentence;
    const hasActionPhrase = ACTION_PHRASE_PATTERN.test(sentence);
    const hasWeakAction = hasActionPhrase || WEAK_ACTION_PATTERN.test(sentence);
    const result: ExtractedDeadline = {
      deadlineMillis: parsed.deadlineMillis,
      hasTime: parsed.hasTime,
      sourceSentence: trimmed,
      dateMatchText: parsed.dateMatchText,
      isUnsure: parsed.isAmbiguousNumeric || !hasActionPhrase,
      hasActionPhrase,
      hasWeakAction,
      isAmbiguousNumeric: parsed.isAmbiguousNumeric
    };

    if (hasActionPhrase) {
      return result;
    }
    if (hasWeakAction && !bestActionFallback) {
      bestActionFallback = result;
    } else if (!weakFallback) {
      weakFallback = result;
    }
  }
  return bestActionFallback ?? weakFallback;
}

export function looksLikeOtp(text: string): boolean {
  if (/\b(otp|verification code|one[- ]time password|security code)\b/i.test(text)) {
    return true;
  }
  return /\b\d{4,8}\b/.test(text) && /\b(code|pin|verify|login)\b/i.test(text);
}

/**
 * Redacts OTPs, phone numbers, and long numeric IDs before any text is sent to an optional AI model.
 */
export function redactPotentialOtps(text: string): string {
  return text
    // Formatted phone numbers with country prefix or separators (e.g. +91 98765-43210, (555) 123-4567)
    .replace(/(?:\+\d{1,3}[\s.-]+|\(\d{3,5}\)[\s.-]*)(?:\d[\s.-]?){7,13}\d\b|\b\d{3,5}[\s.-]\d{3,5}[\s.-]?\d{2,5}\b/g, (m) => {
      const digits = m.replace(/\D/g, "");
      return digits.length >= 10 ? "[PHONE]" : m;
    })
    // Long contiguous numeric IDs / account numbers (9+ digits)
    .replace(/\b\d{9,}\b/g, "[ID]")
    // OTP / PIN / short verification codes (4-8 digits)
    .replace(/\b\d{4,8}\b/g, "[REDACTED]");
}

export function redactSensitiveText(text: string): string {
  return redactPotentialOtps(text);
}

export function hasStrongPersonalProof(subject: string, body: string, sourceSentence = ""): boolean {
  const scope = `${subject} ${sourceSentence} ${body.slice(0, 600)}`;
  if (isSecurityAlertText("", subject, subject, scope)) return true;
  if (isStrictBillText(subject, subject, scope)) return true;
  if (isBusBookingAlertText(subject, subject, scope)) return true;
  if (isDeliveryAlertText(subject, subject, scope)) return true;
  return STRONG_PERSONAL_PROOF_PATTERN.test(scope);
}

export function isPromoOrNewsletter(input: {
  subject: string;
  body: string;
  labels: string[];
  isBulk?: boolean;
}): { isBulkOrPromo: boolean; isNewsletter: boolean; isPromoOffer: boolean; reason: string } {
  const subjectAndLead = `${input.subject} ${input.body.slice(0, 500)}`;
  const isPromoLabel =
    input.labels.includes("CATEGORY_PROMOTIONS") ||
    input.labels.includes("CATEGORY_SOCIAL") ||
    input.labels.includes("CATEGORY_FORUMS");
  const isNewsletter = NEWSLETTER_DIGEST_PATTERN.test(subjectAndLead);
  const isPromoOffer = PROMO_OFFER_PATTERN.test(subjectAndLead);
  const isBulkHeader = Boolean(input.isBulk);

  if (isNewsletter) {
    return {
      isBulkOrPromo: true,
      isNewsletter: true,
      isPromoOffer,
      reason: "Looks like a newsletter or digest."
    };
  }
  if (isPromoOffer) {
    return {
      isBulkOrPromo: true,
      isNewsletter: false,
      isPromoOffer: true,
      reason: "Has a date, but looks like a promotion or offer."
    };
  }
  if (isPromoLabel || isBulkHeader) {
    return {
      isBulkOrPromo: true,
      isNewsletter: false,
      isPromoOffer: false,
      reason: "Sent as bulk or promotional mail."
    };
  }
  return {
    isBulkOrPromo: false,
    isNewsletter: false,
    isPromoOffer: false,
    reason: ""
  };
}

export function isNoiseOrPromoEmail(input: {
  subject: string;
  body: string;
  labels: string[];
  isBulk?: boolean;
}): boolean {
  const check = isPromoOrNewsletter(input);
  if (!check.isBulkOrPromo) return false;
  return !hasStrongPersonalProof(input.subject, input.body);
}

export function analyzeEmailMessage(
  input: {
    externalId: string;
    sender: string;
    subject: string;
    body: string;
    receivedAtMillis: number;
    labels: string[];
    isBulk?: boolean;
    senderRule?: "MUTE" | "IMPORTANT" | "REJECT_TRACK" | null;
  },
  context: AnalyzeContext = {}
): AnalyzedReminder | null {
  const nowMillis = context.nowMillis ?? Date.now();
  const tzOffset = context.tzOffsetMinutes ?? 0;
  const timeZone = normalizeTimeZone(context.timeZone, tzOffset);

  // 1. Sender rules first (Mute drops immediately)
  if (input.senderRule === "MUTE") {
    return null;
  }

  // Pure OTP / one-time verification code emails are never saved; real security alerts keep warning text with codes redacted.
  const isSecurity = isSecurityAlertText("", input.subject, input.subject, input.body.slice(0, 800));
  const combinedHeader = `${input.subject} ${input.body.slice(0, 260)}`;
  if (!isSecurity && looksLikeOtp(combinedHeader)) {
    return null;
  }

  const cleanTitle = input.subject.replace(/^(re|fwd):\s*/i, "").trim().slice(0, 80);

  if (isSecurity) {
    const firstSentence = redactPotentialOtps(
      (input.body.split(/(?<=[.!?\n])\s+/).find((s) => s.trim().length > 12) ?? input.subject)
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 190)
    );
    return {
      externalId: input.externalId,
      title: redactPotentialOtps(cleanTitle || "Security alert"),
      taskCategory: "SECURITY",
      sender: extractSenderDisplay(input.sender),
      subject: redactPotentialOtps(input.subject),
      sourceSentence: firstSentence,
      deadlineMillis: input.receivedAtMillis > 0 ? input.receivedAtMillis : nowMillis,
      hasTime: true,
      priority: "HIGH",
      score: 98,
      confidence: 95,
      needsReview: false,
      reviewReason: "",
      isUnsure: false,
      sourceDeleted: input.labels.includes("TRASH"),
      isDeadlineChangeSignal: false,
      isCancelledSignal: false,
      checklist: []
    };
  }

  // 2. Check bulk/promo/newsletter signals before trusting generic keywords.
  const noiseCheck = isPromoOrNewsletter(input);
  const extracted = extractDeadline(input.subject, input.body, input.receivedAtMillis, {
    timeZone,
    tzOffsetMinutes: tzOffset,
    nowMillis
  });
  const strongProof = hasStrongPersonalProof(input.subject, input.body, extracted?.sourceSentence ?? "");
  const isSenderImportant = input.senderRule === "IMPORTANT";
  const isImportantOrStarred =
    isSenderImportant ||
    input.labels.includes("IMPORTANT") ||
    input.labels.includes("STARRED");

  // Drop newsletters/digests/bulk promos outright unless user trusted the sender OR there is strong personal proof.
  if (noiseCheck.isBulkOrPromo && !isSenderImportant && !strongProof) {
    return null;
  }

  // No date found => not a deadline reminder.
  if (!extracted) {
    return null;
  }

  // 3. Require either an action phrase near the date, strong personal proof, or explicit Important/Starred signal.
  const subjectHasAction = ACTION_PHRASE_PATTERN.test(input.subject) || WEAK_ACTION_PATTERN.test(input.subject);
  if (!extracted.hasActionPhrase && !extracted.hasWeakAction && !isImportantOrStarred && !strongProof) {
    return null;
  }

  // 4. Classify strictly (bill requires bill words + amount OR payment due phrase).
  const taskCategory = classifyTaskCategory(input.subject, input.body);

  // 5. Concentrate on Work-based, Study-based, and Application-related emails (plus strict bills/travel/delivery).
  const isWorkStudyApp = isWorkStudyOrAppText(taskCategory, cleanTitle, input.subject, extracted.sourceSentence);
  const isStrictBillOrTravel =
    isStrictBillText(input.subject, input.subject, extracted.sourceSentence) ||
    isDeliveryAlertText(input.subject, input.subject, extracted.sourceSentence) ||
    isBusBookingAlertText(input.subject, input.subject, extracted.sourceSentence);
  const isFocusedTask = isWorkStudyApp || isStrictBillOrTravel;

  // 6. Confidence scoring (0-100) decides schedule vs. Needs review vs. drop.
  let confidence = 25;
  if (extracted.hasActionPhrase) confidence += 35;
  else if (extracted.hasWeakAction) confidence += 18;
  if (strongProof) confidence += 25;
  if (isWorkStudyApp) confidence += 12;
  if (subjectHasAction) confidence += 10;
  if (isSenderImportant) confidence += 30;
  else if (isImportantOrStarred) confidence += 12;

  const lowerSender = input.sender.toLowerCase();
  const isInstitutionalSender = /\.edu\b|\.ac\.[a-z]{2}\b|placement|exam|gov\.in\b|tneb|bescom|bank|irctc|redbus|abhibus/.test(lowerSender);
  if (isInstitutionalSender && !noiseCheck.isPromoOffer && !noiseCheck.isNewsletter) {
    confidence += 15;
  }

  if (!isFocusedTask && !isSenderImportant) confidence -= 28;
  if (extracted.isAmbiguousNumeric) confidence -= 22;
  if (noiseCheck.isBulkOrPromo && !isSenderImportant) confidence -= 25;
  if (noiseCheck.isPromoOffer && !isSenderImportant) confidence -= 20;
  if (noiseCheck.isNewsletter && !isSenderImportant) confidence -= 35;
  if (input.body.toLowerCase().includes("unsubscribe") && !strongProof && !isSenderImportant) {
    confidence -= 15;
  }

  confidence = Math.max(0, Math.min(100, confidence));
  if (confidence < CONFIDENCE_REVIEW_THRESHOLD) {
    return null;
  }

  const reasons: string[] = [];
  if (noiseCheck.isBulkOrPromo && !isSenderImportant) reasons.push(noiseCheck.reason);
  if (!isFocusedTask && !isSenderImportant) reasons.push("Not clearly work, study, or application related.");
  if (extracted.isAmbiguousNumeric) reasons.push("Date format is ambiguous (DD/MM vs MM/DD).");
  if (!extracted.hasActionPhrase) reasons.push("Found a date without a clear action phrase.");

  const needsReview =
    !isSenderImportant &&
    (confidence < CONFIDENCE_AUTO_THRESHOLD || extracted.isAmbiguousNumeric || !isFocusedTask);
  const senderBoost = isSenderImportant ? 25 : isInstitutionalSender ? 20 : isImportantOrStarred ? 15 : 8;
  const actionBoost = extracted.hasActionPhrase ? 12 : 4;
  const { score, priority } = computeDynamicPriority(extracted.deadlineMillis, nowMillis, {
    taskCategory,
    baseBoost: Math.min(25, Math.round((senderBoost + actionBoost) * 0.7)),
    timeZone,
    tzOffsetMinutes: tzOffset
  });

  return {
    externalId: input.externalId,
    title: cleanTitle || extracted.sourceSentence.slice(0, 80),
    taskCategory,
    sender: extractSenderDisplay(input.sender),
    subject: input.subject,
    sourceSentence: extracted.sourceSentence,
    deadlineMillis: extracted.deadlineMillis,
    hasTime: extracted.hasTime,
    priority,
    score,
    confidence,
    needsReview,
    reviewReason: needsReview ? (reasons[0] ?? "Low confidence — please confirm if this is a task.") : "",
    isUnsure: needsReview || extracted.isAmbiguousNumeric,
    sourceDeleted: input.labels.includes("TRASH"),
    isDeadlineChangeSignal: isDeadlineExtensionText(`${input.subject} ${extracted.sourceSentence}`),
    isCancelledSignal: isCancellationText(`${input.subject} ${extracted.sourceSentence} ${input.body.slice(0, 400)}`),
    checklist: extractActionChecklist(`${input.subject}\n${input.body.slice(0, 4000)}`)
  };
}

export function extractSenderDisplay(rawFrom: string): string {
  const trimmed = rawFrom.trim();
  const lt = trimmed.indexOf("<");
  if (lt > 0) {
    return trimmed.slice(0, lt).replace(/^["']+|["']+$/g, "").trim() || trimmed;
  }
  return trimmed.replace(/^["']+|["']+$/g, "").trim();
}

export function computeMorning630Millis(deadlineMillis: number, timeZone = "UTC", tzOffsetMinutes = 0): number {
  const safeTz = normalizeTimeZone(timeZone, tzOffsetMinutes);
  const parts = getZonedParts(deadlineMillis, safeTz);
  return (
    zonedDateTimeToUtcMillis(parts.year, parts.month, parts.day, 6, 30, safeTz, tzOffsetMinutes) ??
    deadlineMillis
  );
}
