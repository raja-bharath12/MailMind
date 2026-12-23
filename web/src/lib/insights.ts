import { getCategoryGroup } from "./categories";
import { addDaysToYmd, DAY_MS, formatYmdInZone, getZonedParts, normalizeTimeZone, startOfDayInZone } from "./timezone";

export type InsightsRange = "week" | "month" | "year";

export interface InsightTaskInput {
  id: number;
  title: string;
  taskCategory: string;
  subject: string;
  sourceSentence: string;
  sender: string;
  sourceType: string;
  sourceId: string;
  deadlineMillis: number;
  hasTime: boolean;
  completedAtMillis: number;
  status: string; // ACTIVE | DONE | DISMISSED
  needsReview: boolean;
  isCancelled: boolean;
  reviewOutcome: string; // "" | "CORRECT" | "NOT_DEADLINE" | "FIXED_DATE"
  reviewedAt: number;
  createdAt: number;
}

export interface SyncRunInput {
  accountEmail: string;
  scanned: number;
  filtered: number;
  needsReview: number;
  tasksCreated: number;
  createdAt: number;
}

export interface InsightTaskLite {
  id: number;
  title: string;
  taskCategory: string;
  statusLabel: string;
  deadlineMillis: number;
  hasTime: boolean;
  sourceId: string;
}

export interface InsightsResponse {
  range: InsightsRange;
  timeZone: string;
  hasAnyData: boolean;
  summary: {
    completedThisWeek: number;
    onTimePct: number | null;
    missedCount: number;
    accuracyPct: number | null;
    reviewedCount: number;
  };
  byCategory: Array<{ name: string; key: string; value: number; taskIds: number[] }>;
  byStatus: Array<{ name: string; key: string; value: number; taskIds: number[] }>;
  weeklyProgress: Array<{
    week: string;
    onTime: number;
    late: number;
    missed: number;
    taskIds: number[];
    onTimeIds: number[];
    lateIds: number[];
    missedIds: number[];
  }>;
  upcomingWorkload: Array<{ day: string; ymd: string; count: number; taskIds: number[] }>;
  completedByDay: Array<{ day: string; count: number; taskIds: number[] }>;
  completionTrend: Array<{ week: string; pct: number | null; completed: number; onTime: number; taskIds: number[] }>;
  accuracyTrend: Array<{ week: string; pct: number | null; correct: number; reviewed: number; taskIds: number[] }>;
  mailProcessing: Array<{ stage: string; key: string; count: number }>;
  tasksById: Record<number, InsightTaskLite>;
}

function getMondayStart(ms: number, timeZone: string): number {
  const parts = getZonedParts(ms, timeZone);
  const diffFromMon = (parts.weekday + 6) % 7;
  const mon = addDaysToYmd(parts.year, parts.month, parts.day, -diffFromMon);
  const approx = Date.UTC(mon.year, mon.month - 1, mon.day, 12, 0, 0);
  return startOfDayInZone(approx, timeZone);
}

function shortDayLabel(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric"
  }).format(new Date(ms));
}

function weekBucketLabel(weekStartMs: number, timeZone: string): string {
  return shortDayLabel(weekStartMs, timeZone);
}

export function getTaskStatusBucket(
  t: InsightTaskInput,
  nowMillis: number
): "done_on_time" | "done_late" | "pending" | "missed" | "excluded" {
  if (t.isCancelled || t.status === "DISMISSED" || t.needsReview) {
    return "excluded";
  }
  if (t.status === "DONE") {
    if (t.completedAtMillis <= 0) return "excluded"; // Unknown completion timestamp stays uncounted rather than fabricated.
    return t.completedAtMillis <= t.deadlineMillis ? "done_on_time" : "done_late";
  }
  if (t.status === "ACTIVE") {
    return t.deadlineMillis < nowMillis ? "missed" : "pending";
  }
  return "excluded";
}

export function computeInsights(input: {
  tasks: InsightTaskInput[];
  syncRuns: SyncRunInput[];
  range: InsightsRange;
  nowMillis: number;
  timeZone: string;
}): InsightsResponse {
  const safeTz = normalizeTimeZone(input.timeZone);
  const now = input.nowMillis;
  const todayStart = startOfDayInZone(now, safeTz);
  const currentWeekStart = getMondayStart(now, safeTz);

  const windowDays = input.range === "week" ? 7 : input.range === "month" ? 30 : 365;
  const windowStart = todayStart - (windowDays - 1) * DAY_MS;
  const weeksToShow = input.range === "week" ? 4 : input.range === "month" ? 6 : 12;

  const tasksById: Record<number, InsightTaskLite> = {};
  for (const t of input.tasks) {
    const bucket = getTaskStatusBucket(t, now);
    const statusLabel =
      t.isCancelled ? "Cancelled"
        : t.needsReview ? "Needs review"
          : t.status === "DISMISSED" ? "Dismissed"
            : bucket === "done_on_time" ? "Done on time"
              : bucket === "done_late" ? "Done late"
                : bucket === "missed" ? "Missed"
                  : bucket === "pending" ? "Pending"
                    : "Completed";
    tasksById[t.id] = {
      id: t.id,
      title: t.title,
      taskCategory: t.taskCategory,
      statusLabel,
      deadlineMillis: t.deadlineMillis,
      hasTime: t.hasTime,
      sourceId: t.sourceId
    };
  }

  // Filter non-dismissed tasks whose relevant date falls inside the selected window.
  const inWindowTasks = input.tasks.filter((t) => {
    if (t.status === "DISMISSED" || t.needsReview || t.isCancelled) return false;
    const refMs = t.status === "DONE" && t.completedAtMillis > 0 ? t.completedAtMillis : t.deadlineMillis;
    return refMs >= windowStart && refMs <= now + 365 * DAY_MS;
  });

  // 1. Category Pie (Work, Billing, Security, Other)
  const catMap: Record<"work" | "billing" | "security" | "other", number[]> = {
    work: [], billing: [], security: [], other: []
  };
  for (const t of inWindowTasks) {
    const grp = getCategoryGroup(t.taskCategory, t.title, t.subject, t.sourceSentence);
    catMap[grp].push(t.id);
  }
  const byCategory = [
    { key: "work", name: "Work & Study", value: catMap.work.length, taskIds: catMap.work },
    { key: "billing", name: "Billing", value: catMap.billing.length, taskIds: catMap.billing },
    { key: "security", name: "Security", value: catMap.security.length, taskIds: catMap.security },
    { key: "other", name: "Other", value: catMap.other.length, taskIds: catMap.other }
  ];

  // 2. Status Donut (Done on time, Done late, Pending, Missed)
  const statusMap: Record<"done_on_time" | "done_late" | "pending" | "missed", number[]> = {
    done_on_time: [], done_late: [], pending: [], missed: []
  };
  for (const t of inWindowTasks) {
    const st = getTaskStatusBucket(t, now);
    if (st !== "excluded") statusMap[st].push(t.id);
  }
  const byStatus = [
    { key: "done_on_time", name: "Done on time", value: statusMap.done_on_time.length, taskIds: statusMap.done_on_time },
    { key: "done_late", name: "Done late", value: statusMap.done_late.length, taskIds: statusMap.done_late },
    { key: "pending", name: "Pending", value: statusMap.pending.length, taskIds: statusMap.pending },
    { key: "missed", name: "Missed", value: statusMap.missed.length, taskIds: statusMap.missed }
  ];

  // Summary cards (real DB values; null when denominator is 0)
  const completedThisWeek = input.tasks.filter(
    (t) => t.status === "DONE" && t.completedAtMillis >= currentWeekStart
  ).length;
  const timedDoneCount = statusMap.done_on_time.length + statusMap.done_late.length;
  const onTimePct = timedDoneCount > 0
    ? Math.round((statusMap.done_on_time.length / timedDoneCount) * 100)
    : null;
  const missedCount = statusMap.missed.length;

  const reviewedInWindow = input.tasks.filter(
    (t) => t.reviewedAt >= windowStart && (t.reviewOutcome === "CORRECT" || t.reviewOutcome === "NOT_DEADLINE" || t.reviewOutcome === "FIXED_DATE")
  );
  const correctInWindow = reviewedInWindow.filter((t) => t.reviewOutcome === "CORRECT");
  const accuracyPct = reviewedInWindow.length > 0
    ? Math.round((correctInWindow.length / reviewedInWindow.length) * 100)
    : null;

  // 3. Weekly Progress (Stacked Bar), 5. Completion Trend (Line), 6. Accuracy Trend (Line)
  const weeklyProgress: InsightsResponse["weeklyProgress"] = [];
  const completionTrend: InsightsResponse["completionTrend"] = [];
  const accuracyTrend: InsightsResponse["accuracyTrend"] = [];

  for (let i = weeksToShow - 1; i >= 0; i--) {
    const wStart = currentWeekStart - i * 7 * DAY_MS;
    const wEnd = wStart + 7 * DAY_MS;
    const label = weekBucketLabel(wStart, safeTz);

    const onTimeIds: number[] = [];
    const lateIds: number[] = [];
    const missedIds: number[] = [];

    for (const t of input.tasks) {
      if (t.status === "DONE" && t.completedAtMillis >= wStart && t.completedAtMillis < wEnd) {
        if (t.completedAtMillis <= t.deadlineMillis) onTimeIds.push(t.id);
        else lateIds.push(t.id);
      } else if (
        t.status === "ACTIVE" &&
        !t.needsReview &&
        !t.isCancelled &&
        t.deadlineMillis >= wStart &&
        t.deadlineMillis < Math.min(wEnd, now)
      ) {
        missedIds.push(t.id);
      }
    }

    const doneTotal = onTimeIds.length + lateIds.length;
    weeklyProgress.push({
      week: label,
      onTime: onTimeIds.length,
      late: lateIds.length,
      missed: missedIds.length,
      taskIds: [...onTimeIds, ...lateIds, ...missedIds],
      onTimeIds,
      lateIds,
      missedIds
    });

    completionTrend.push({
      week: label,
      pct: doneTotal > 0 ? Math.round((onTimeIds.length / doneTotal) * 100) : null,
      completed: doneTotal,
      onTime: onTimeIds.length,
      taskIds: [...onTimeIds, ...lateIds]
    });

    const revWeek = input.tasks.filter(
      (t) =>
        t.reviewedAt >= wStart &&
        t.reviewedAt < wEnd &&
        (t.reviewOutcome === "CORRECT" || t.reviewOutcome === "NOT_DEADLINE" || t.reviewOutcome === "FIXED_DATE")
    );
    const corWeek = revWeek.filter((t) => t.reviewOutcome === "CORRECT");
    accuracyTrend.push({
      week: label,
      pct: revWeek.length > 0 ? Math.round((corWeek.length / revWeek.length) * 100) : null,
      correct: corWeek.length,
      reviewed: revWeek.length,
      taskIds: revWeek.map((t) => t.id)
    });
  }

  // 4. Upcoming Workload (next 14 days from today start in user's timezone)
  const upcomingWorkload: InsightsResponse["upcomingWorkload"] = [];
  const completedByDay: InsightsResponse["completedByDay"] = [];
  const weekDayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  for (let d = 0; d < 7; d++) {
    const dayStart = currentWeekStart + d * DAY_MS;
    const dayEnd = dayStart + DAY_MS;
    const matchingIds = input.tasks
      .filter((t) => t.status === "DONE" && t.completedAtMillis >= dayStart && t.completedAtMillis < dayEnd)
      .map((t) => t.id);
    completedByDay.push({
      day: weekDayNames[d],
      count: matchingIds.length,
      taskIds: matchingIds
    });
  }
  const todayParts = getZonedParts(todayStart + 12 * 3_600_000, safeTz);
  for (let d = 0; d < 14; d++) {
    const next = addDaysToYmd(todayParts.year, todayParts.month, todayParts.day, d);
    const dayYmd = `${next.year}-${String(next.month).padStart(2, "0")}-${String(next.day).padStart(2, "0")}`;
    const dayMs = Date.UTC(next.year, next.month - 1, next.day, 12, 0, 0);
    const label = shortDayLabel(dayMs, "UTC");
    const matchingIds = input.tasks
      .filter(
        (t) =>
          t.status === "ACTIVE" &&
          !t.needsReview &&
          !t.isCancelled &&
          formatYmdInZone(t.deadlineMillis, safeTz) === dayYmd
      )
      .map((t) => t.id);

    upcomingWorkload.push({
      day: d === 0 ? "Today" : label,
      ymd: dayYmd,
      count: matchingIds.length,
      taskIds: matchingIds
    });
  }

  // 7. Mail Processing (strictly from real sync_runs rows in selected window)
  const windowRuns = input.syncRuns.filter((r) => r.createdAt >= windowStart);
  const scanned = windowRuns.reduce((sum, r) => sum + Number(r.scanned || 0), 0);
  const filtered = windowRuns.reduce((sum, r) => sum + Number(r.filtered || 0), 0);
  const needsReview = windowRuns.reduce((sum, r) => sum + Number(r.needsReview || 0), 0);
  const tasksCreated = windowRuns.reduce((sum, r) => sum + Number(r.tasksCreated || 0), 0);

  const mailProcessing = [
    { key: "scanned", stage: "Scanned", count: scanned },
    { key: "filtered", stage: "Filtered out", count: filtered },
    { key: "needs_review", stage: "Needs review", count: needsReview },
    { key: "tasks_created", stage: "Tasks created", count: tasksCreated }
  ];

  const hasAnyData =
    input.tasks.length > 0 || windowRuns.length > 0;

  return {
    range: input.range,
    timeZone: safeTz,
    hasAnyData,
    summary: {
      completedThisWeek,
      onTimePct,
      missedCount,
      accuracyPct,
      reviewedCount: reviewedInWindow.length
    },
    byCategory,
    byStatus,
    weeklyProgress,
    upcomingWorkload,
    completedByDay,
    completionTrend,
    accuracyTrend,
    mailProcessing,
    tasksById
  };
}
