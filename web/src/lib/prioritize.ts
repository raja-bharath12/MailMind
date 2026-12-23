import { DAY_MS, startOfDayInZone } from "./timezone";
import { isStrictBillText } from "./categories";
import type { ReminderDTO } from "./types";

export interface RankedTask {
  reminder: ReminderDTO;
  rankScore: number;
  urgencyScore: number;
  consequenceScore: number;
  senderScore: number;
  effortScore: number;
  reason: string;
}

const INSTITUTIONAL_SENDER_RE =
  /\.edu\b|\.ac\.[a-z]{2}\b|placement|exam|faculty|professor|dean|registrar|gov\.in\b|tneb|bescom|bank|irctc|redbus|abhibus|unstop/i;

const QUICK_EFFORT_RE =
  /\b(pay|bill|fee|form|register|registration|confirm|rsvp|upload|acknowledge|verify|check\s+in|book)\b/i;

const HEAVY_EFFORT_RE =
  /\b(interview|exam|midterm|final|viva|hackathon|assessment|coding\s+test|project\s+review|presentation)\b/i;

function formatTimeLeft(remainingMs: number): string {
  if (remainingMs < 0) return "Overdue";
  const mins = Math.round(remainingMs / 60_000);
  if (mins < 60) return `Due in ${Math.max(1, mins)}m`;
  const hrs = Math.round(remainingMs / 3_600_000);
  if (hrs < 24) return `Due in ${hrs}h`;
  const days = Math.round(remainingMs / DAY_MS);
  if (days === 1) return "Due tomorrow";
  return `Due in ${days}d`;
}

export function scoreTaskForPriorityList(
  r: ReminderDTO,
  nowMillis: number,
  timeZone = "UTC"
): RankedTask {
  const remaining = r.deadlineMillis - nowMillis;
  const todayStart = startOfDayInZone(nowMillis, timeZone);
  const isOverdue = remaining < 0 || r.deadlineMillis < todayStart;

  // 1. Urgency (0-50)
  let urgencyScore = 6;
  if (isOverdue) urgencyScore = 50;
  else if (remaining <= 6 * 3_600_000) urgencyScore = 46;
  else if (remaining <= DAY_MS) urgencyScore = 40;
  else if (remaining <= 3 * DAY_MS) urgencyScore = 28;
  else if (remaining <= 7 * DAY_MS) urgencyScore = 16;

  // 2. Consequence (0-25)
  let consequenceScore = 8;
  let consequenceLabel = "";
  const combined = `${r.title} ${r.subject} ${r.sourceSentence}`;
  if (r.taskCategory === "SECURITY") {
    consequenceScore = 25;
    consequenceLabel = "Security alert";
  } else if (r.taskCategory === "INTERVIEW") {
    consequenceScore = 23;
    consequenceLabel = "Placement / interview";
  } else if (r.taskCategory === "ASSESSMENT") {
    consequenceScore = 22;
    consequenceLabel = /\bexam|midterm|final|viva\b/i.test(combined) ? "Exam" : "Submission / test";
  } else if (isStrictBillText(r.title, r.subject, r.sourceSentence) || r.taskCategory === "PAYMENT") {
    consequenceScore = 18;
    consequenceLabel = "Payment due";
  } else if (/\bapply|application|scholarship|admission|register\b/i.test(combined)) {
    consequenceScore = 16;
    consequenceLabel = "Application";
  } else if (r.taskCategory === "MEETING") {
    consequenceScore = 12;
    consequenceLabel = "Scheduled meeting";
  }

  // 3. Sender trust / importance (0-15)
  let senderScore = 4;
  let senderLabel = "";
  const senderStr = `${r.sender} ${r.sourceId}`;
  if (INSTITUTIONAL_SENDER_RE.test(senderStr)) {
    senderScore = 15;
    senderLabel = /\.edu\b|\.ac\./i.test(senderStr) ? "College sender" : "Official sender";
  } else if (r.sender && r.sender !== r.sourceId) {
    senderScore = 8;
  }

  // 4. Effort (0-10 — quick tasks get higher ROI boost so fast wins don't slip!)
  let effortScore = 5;
  let effortLabel = "";
  if (HEAVY_EFFORT_RE.test(combined)) {
    effortScore = 2;
    effortLabel = "Needs prep";
  } else if (QUICK_EFFORT_RE.test(combined)) {
    effortScore = 10;
    effortLabel = "Quick action";
  }

  const parts: string[] = [isOverdue ? "Overdue" : formatTimeLeft(remaining)];
  if (consequenceLabel) parts.push(consequenceLabel);
  if (senderLabel) parts.push(senderLabel);
  if (effortLabel) parts.push(effortLabel);

  return {
    reminder: r,
    rankScore: urgencyScore + consequenceScore + senderScore + effortScore,
    urgencyScore,
    consequenceScore,
    senderScore,
    effortScore,
    reason: parts.slice(0, 3).join(" · ")
  };
}

export function rankTopTasks(
  reminders: ReminderDTO[],
  nowMillis: number,
  timeZone = "UTC",
  limit = 3
): RankedTask[] {
  return reminders
    .filter((r) => r.status === "ACTIVE" && !r.needsReview && !r.isCancelled)
    .map((r) => scoreTaskForPriorityList(r, nowMillis, timeZone))
    .sort((a, b) => b.rankScore - a.rankScore || a.reminder.deadlineMillis - b.reminder.deadlineMillis)
    .slice(0, Math.max(0, limit));
}
