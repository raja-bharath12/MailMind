import { isDayBeforeAlertCandidate, isSecurityAlertText } from "./categories";
import type { Priority, TaskCategory } from "./types";

const STRONG_KEYWORDS = [
  "urgent", "deadline", "last date", "due date", "due by", "submit", "submission",
  "interview", "exam", "viva", "assessment", "quiz", "payment", "pay now", "invoice", "emi",
  "renewal", "expires", "expiring", "overdue", "hall ticket", "fee reminder",
  "bill due", "ebill", "e-bill", "electricity bill", "water bill", "gas bill", "broadband",
  "out for delivery", "arriving today", "arriving tomorrow", "expected delivery",
  "bus booking", "bus ticket", "boarding point", "e-ticket", "eticket", "pnr",
  "action required", "valid till", "valid until", "shortlisted",
  "coding test", "online test", "round 1", "round 2"
];

const WEAK_KEYWORDS = [
  "due", "meeting", "register", "registration", "appointment", "reminder",
  "schedule", "confirm", "delivery", "delivered", "shipment", "shipped", "parcel",
  "courier", "bus", "redbus", "abhibus", "boarding", "departure", "journey", "bill",
  "recharge", "statement", "receipt", "assignment", "notice", "apply",
  "application", "slot", "hackathon", "workshop", "webinar", "session",
  "event", "task", "test", "fee", "before", "expires on", "closing soon"
];

const PROMO_NOISE_PATTERN =
  /(\b\d{1,2}%\s*off\b|\bflat discount\b|\bflash sale\b|\bclearance sale\b|\byour shot at\b|\bwin\s*\$|\bgiveaway\b|\bsweepstakes\b|\bintroducing\b|\bnew feature\b|\bproduct update\b|\b2\.0 is here\b|\bwebinar replay\b|\bupgrade now\b|\brefer a friend\b|\blimited[- ]time deal\b|\bblack friday\b|\bcyber monday\b|\bweekly digest\b|\bnewsletter\b|\bspecial offer\b|\bexclusive deal\b)/i;

const MONTH_INDEX: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
  may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7,
  sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11
};

const WEEKDAY_INDEX: Record<string, number> = {
  sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2,
  wednesday: 3, wed: 3, thursday: 4, thu: 4, friday: 5, fri: 5, saturday: 6, sat: 6
};

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTH_NAMES = "(?:jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)";

export function classifyTaskCategory(title: string, body: string): TaskCategory {
  if (isSecurityAlertText("", title, "", body)) return "SECURITY";
  const text = `${title} ${body}`.toLowerCase();
  if (/\b(fee|fees|payment|pay now|invoice|emi|bill|ebill|e-bill|electricity|water bill|gas bill|broadband|wifi|billing|renewal|renew|tuition|overdue|expires|subscription|ends soon|ending soon|receipt|statement|premium|recharge|rent|auto-debit|membership|insurance|delivery|out for delivery|delivered|shipment|shipped|dispatch|courier|parcel|package|arriving today|arriving tomorrow|expected delivery|bus|bus booking|bus ticket|redbus|abhibus|ksrtc|tnstc|apsrtc|boarding|departure|pnr|e-ticket|eticket|journey)\b/.test(text)) return "PAYMENT";
  if (/\b(interview|hr round|screening|placement drive|viva|round 1|round 2|shortlisted|hiring|intern|internship)\b/.test(text)) return "INTERVIEW";
  if (/\b(assessment|quiz|exam|assignment|hall ticket|hackathon|coding test|online test|midterm|final exam)\b/.test(text)) return "ASSESSMENT";
  if (/\b(meeting|appointment|demo|webinar|standup|workshop)\b/.test(text)) return "MEETING";
  return "IMPORTANT_WORK";
}

export function categoryLabel(category: TaskCategory): string {
  switch (category) {
    case "ASSESSMENT": return "Assessment";
    case "INTERVIEW": return "Interview";
    case "PAYMENT": return "Payment";
    case "MEETING": return "Meeting";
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

export function scoreKeywords(subject: string, body: string): number {
  const combined = `${subject} ${body}`.toLowerCase();
  if (STRONG_KEYWORDS.some((k) => combined.includes(k))) return 25;
  if (WEAK_KEYWORDS.some((k) => combined.includes(k))) return 10;
  return 0;
}

export function computePriority(
  deadlineMillis: number,
  nowMillis: number,
  senderScore: number,
  keywordScore: number
): { score: number; priority: Priority } {
  const remaining = deadlineMillis - nowMillis;
  const deadlineScore = remaining <= DAY_MS ? 50 : remaining <= 3 * DAY_MS ? 35 : remaining <= 7 * DAY_MS ? 20 : 5;
  const total = Math.max(0, deadlineScore + Math.min(25, Math.max(0, senderScore)) + Math.min(25, Math.max(0, keywordScore)));
  const priority: Priority = total >= 70 ? "HIGH" : total >= 40 ? "MEDIUM" : "LOW";
  return { score: total, priority };
}

function parseTimeHint(sentence: string): { hour: number; minute: number; inferred: boolean } {
  const m = sentence.match(/\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(am|pm)\b/i);
  if (m) {
    let hour = Number(m[1]);
    const minute = m[2] ? Number(m[2]) : 0;
    const ampm = m[3].toLowerCase();
    if (ampm === "pm" && hour < 12) hour += 12;
    if (ampm === "am" && hour === 12) hour = 0;
    return { hour, minute, inferred: false };
  }
  const m24 = sentence.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (m24) {
    return { hour: Number(m24[1]), minute: Number(m24[2]), inferred: false };
  }
  return { hour: 17, minute: 0, inferred: true };
}

function buildRolloverDate(
  year: number,
  monthIndex: number,
  day: number,
  hour: number,
  minute: number,
  hasExplicitYear: boolean,
  anchorMillis: number
): number | null {
  if (monthIndex < 0 || monthIndex > 11 || day < 1 || day > 31) return null;
  const d = new Date(year, monthIndex, day, hour, minute, 0, 0);
  if (d.getMonth() !== monthIndex || d.getDate() !== day) return null;
  if (!hasExplicitYear && d.getTime() < anchorMillis - 7 * DAY_MS) {
    d.setFullYear(d.getFullYear() + 1);
  }
  return d.getTime();
}

function parseDateInSentence(sentence: string, anchorMillis: number): { deadlineMillis: number; isUnsure: boolean } | null {
  const lower = sentence.toLowerCase();
  const anchor = new Date(anchorMillis);
  const { hour, minute, inferred } = parseTimeHint(sentence);

  if (/\btoday\b|\btonight\b|\bby eod\b/.test(lower)) {
    const d = new Date(anchor);
    d.setHours(hour, minute, 0, 0);
    return { deadlineMillis: d.getTime(), isUnsure: inferred };
  }
  if (/\btomorrow\b/.test(lower)) {
    const d = new Date(anchor);
    d.setDate(d.getDate() + 1);
    d.setHours(hour, minute, 0, 0);
    return { deadlineMillis: d.getTime(), isUnsure: inferred };
  }

  const weekdayMatch = lower.match(/\b(?:next|this|on|by)\s+(sunday|sun|monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat)\b/);
  if (weekdayMatch) {
    const targetDow = WEEKDAY_INDEX[weekdayMatch[1]];
    const d = new Date(anchor);
    let diff = (targetDow - d.getDay() + 7) % 7;
    if (diff === 0) diff = 7;
    d.setDate(d.getDate() + diff);
    d.setHours(hour, minute, 0, 0);
    return { deadlineMillis: d.getTime(), isUnsure: inferred };
  }

  // ISO yyyy-mm-dd
  const iso = sentence.match(/\b(20\d{2})-(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])\b/);
  if (iso) {
    const millis = buildRolloverDate(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), hour, minute, true, anchorMillis);
    if (millis !== null) return { deadlineMillis: millis, isUnsure: inferred };
  }

  // DD/MM(/YYYY), DD-MM(/YYYY), or DD.MM(/YYYY)
  const numeric = sentence.match(/\b(0?[1-9]|[12]\d|3[01])[\/.\-](0?[1-9]|1[0-2])(?:[\/.\-](\d{2,4}))?\b/);
  if (numeric) {
    const first = Number(numeric[1]);
    const second = Number(numeric[2]);
    const hasYear = Boolean(numeric[3]);
    const yearRaw = numeric[3] ? Number(numeric[3]) : anchor.getFullYear();
    const year = yearRaw < 100 ? 2000 + yearRaw : yearRaw;
    const millis = buildRolloverDate(year, second - 1, first, hour, minute, hasYear, anchorMillis);
    if (millis !== null) {
      const ambiguous = first <= 12 && second <= 12 && first !== second;
      return { deadlineMillis: millis, isUnsure: ambiguous || inferred };
    }
  }

  // Month name + day (e.g. "Dec 28", "Dec 28th, 2026")
  const md = lower.match(new RegExp(`\\b(${MONTH_NAMES})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d{2}))?\\b`));
  if (md) {
    const millis = buildRolloverDate(
      md[3] ? Number(md[3]) : anchor.getFullYear(),
      MONTH_INDEX[md[1]],
      Number(md[2]),
      hour,
      minute,
      Boolean(md[3]),
      anchorMillis
    );
    if (millis !== null) return { deadlineMillis: millis, isUnsure: inferred };
  }

  // Day + Month name (e.g. "28 Dec", "28th December 2026")
  const dm = lower.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_NAMES})(?:,?\\s+(20\\d{2}))?\\b`));
  if (dm) {
    const millis = buildRolloverDate(
      dm[3] ? Number(dm[3]) : anchor.getFullYear(),
      MONTH_INDEX[dm[2]],
      Number(dm[1]),
      hour,
      minute,
      Boolean(dm[3]),
      anchorMillis
    );
    if (millis !== null) return { deadlineMillis: millis, isUnsure: inferred };
  }

  return null;
}

export function extractDeadline(
  subject: string,
  body: string,
  referenceMillis: number
): { deadlineMillis: number; sourceSentence: string; isUnsure: boolean } | null {
  const anchor = referenceMillis > 0 ? referenceMillis : Date.now();
  const candidates = [subject, ...body.split(/(?<=[.!?\n])\s+/)];
  let fallback: { deadlineMillis: number; sourceSentence: string; isUnsure: boolean } | null = null;

  for (const raw of candidates) {
    const sentence = raw.replace(/\s+/g, " ").trim();
    if (sentence.length < 4) continue;
    const parsed = parseDateInSentence(sentence, anchor);
    if (!parsed) continue;
    const delta = parsed.deadlineMillis - anchor;
    if (delta < -14 * DAY_MS || delta > 365 * DAY_MS) continue;
    const trimmed = sentence.length > 180 ? `${sentence.slice(0, 179).trim()}…` : sentence;
    if (scoreKeywords(sentence, "") > 0) {
      return { deadlineMillis: parsed.deadlineMillis, sourceSentence: trimmed, isUnsure: parsed.isUnsure };
    }
    if (!fallback) {
      fallback = { deadlineMillis: parsed.deadlineMillis, sourceSentence: trimmed, isUnsure: parsed.isUnsure };
    }
  }
  return fallback;
}

export function looksLikeOtp(text: string): boolean {
  if (/\b(otp|verification code|one[- ]time password|security code)\b/i.test(text)) {
    return true;
  }
  return /\b\d{4,8}\b/.test(text) && /\b(code|pin|verify|login)\b/i.test(text);
}

export function isHighValueEmail(subject: string, body: string): boolean {
  const combined = `${subject} ${body}`;
  if (isSecurityAlertText("", subject, subject, body)) return true;
  if (isDayBeforeAlertCandidate("", subject, subject, body)) return true;
  return /\b(interview|shortlisted|offer letter|hall ticket|assessment|coding test|online test|exam|assignment|placement drive|viva)\b/i.test(combined);
}

export function isNoiseOrPromoEmail(input: {
  subject: string;
  body: string;
  labels: string[];
  isBulk?: boolean;
}): boolean {
  const highValue = isHighValueEmail(input.subject, input.body);
  if (highValue) return false;

  const isPromoLabel =
    input.labels.includes("CATEGORY_PROMOTIONS") ||
    input.labels.includes("CATEGORY_SOCIAL") ||
    input.labels.includes("CATEGORY_FORUMS");

  if (isPromoLabel || input.isBulk) {
    return true;
  }
  return PROMO_NOISE_PATTERN.test(`${input.subject} ${input.body.slice(0, 600)}`);
}

export function redactPotentialOtps(text: string): string {
  return text.replace(/\b\d{4,8}\b/g, "[REDACTED]");
}

export function analyzeEmailMessage(input: {
  externalId: string;
  sender: string;
  subject: string;
  body: string;
  receivedAtMillis: number;
  labels: string[];
  isBulk?: boolean;
  senderRule?: "MUTE" | "IMPORTANT" | null;
}) {
  if (input.senderRule === "MUTE") {
    return null;
  }

  // Strictly skip pure OTP / one-time verification code emails; keep real security warnings (with codes redacted).
  const isSecurity = isSecurityAlertText("", input.subject, input.subject, input.body.slice(0, 800));
  const combinedHeader = `${input.subject} ${input.body.slice(0, 260)}`;
  if (!isSecurity && looksLikeOtp(combinedHeader)) {
    return null;
  }

  const cleanTitle = input.subject.replace(/^(re|fwd):\s*/i, "").trim().slice(0, 80);

  // High-priority security warnings surface immediately even without a deadline date.
  if (isSecurity) {
    const firstSentence = redactPotentialOtps(
      (input.body.split(/(?<=[.!?\n])\s+/).find((s) => s.trim().length > 12) ?? input.subject)
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 170)
    );
    return {
      externalId: input.externalId,
      title: redactPotentialOtps(cleanTitle || "Security alert"),
      taskCategory: "SECURITY" as TaskCategory,
      sender: extractSenderDisplay(input.sender),
      subject: redactPotentialOtps(input.subject),
      sourceSentence: firstSentence,
      deadlineMillis: input.receivedAtMillis > 0 ? input.receivedAtMillis : Date.now(),
      priority: "HIGH" as Priority,
      score: 98,
      isUnsure: false,
      sourceDeleted: input.labels.includes("TRASH")
    };
  }

  // Smart Noise Blocker: drop boring promotions, contests, newsletters, and product launches
  // unless the user explicitly marked this sender as IMPORTANT.
  if (input.senderRule !== "IMPORTANT" && isNoiseOrPromoEmail(input)) {
    return null;
  }

  const keywordScore = scoreKeywords(input.subject, input.body);
  const extracted = extractDeadline(input.subject, input.body, input.receivedAtMillis);
  const importantOrStarred =
    input.senderRule === "IMPORTANT" ||
    input.labels.includes("IMPORTANT") ||
    input.labels.includes("STARRED");
  if (!extracted || (keywordScore === 0 && !importantOrStarred)) {
    return null;
  }
  const lowerSender = input.sender.toLowerCase();
  const senderScore = importantOrStarred || /\.edu|\.ac\.|bank|accounts|placement|exam|gov\.in|tneb/.test(lowerSender) ? 25 : 10;
  const { score, priority } = computePriority(extracted.deadlineMillis, Date.now(), senderScore, keywordScore);
  const boostedScore = input.senderRule === "IMPORTANT" ? Math.min(100, score + 15) : score;
  const boostedPriority: Priority = boostedScore >= 70 ? "HIGH" : boostedScore >= 40 ? "MEDIUM" : priority;

  return {
    externalId: input.externalId,
    title: cleanTitle || extracted.sourceSentence.slice(0, 80),
    taskCategory: classifyTaskCategory(input.subject, input.body),
    sender: extractSenderDisplay(input.sender),
    subject: input.subject,
    sourceSentence: extracted.sourceSentence,
    deadlineMillis: extracted.deadlineMillis,
    priority: boostedPriority,
    score: boostedScore,
    isUnsure: extracted.isUnsure,
    sourceDeleted: input.labels.includes("TRASH")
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

export function computeMorning630Millis(deadlineMillis: number): number {
  const d = new Date(deadlineMillis);
  d.setHours(6, 30, 0, 0);
  return d.getTime();
}
