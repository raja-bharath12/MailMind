import { computeMorning630Millis } from "./analyzer";
import { DAY_MS, formatTimeInZone, getZonedParts, normalizeTimeZone } from "./timezone";

export type ScheduledEventType =
  | "MORNING"
  | "ONE_DAY"
  | "TWO_HOURS"
  | "AT_DEADLINE"
  | "FOLLOWUP";

export interface NotificationPrefs {
  morningEnabled: boolean;
  oneDayEnabled: boolean;
  twoHoursEnabled: boolean;
  atDeadlineEnabled: boolean;
  followupEnabled: boolean;
  newMailEnabled: boolean;
  quietStartHour: number; // 0-23
  quietEndHour: number; // 0-23
  hideLockDetails: boolean;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  morningEnabled: true,
  oneDayEnabled: true,
  twoHoursEnabled: true,
  atDeadlineEnabled: true,
  followupEnabled: true,
  newMailEnabled: true,
  quietStartHour: 22,
  quietEndHour: 6,
  hideLockDetails: false
};

export interface DueEventCandidate {
  eventType: ScheduledEventType;
  scheduledFor: number;
  timeLabel: string;
}

// Keep delivery window tight so a 5-min cron hits events once and never bursts stale missed alerts.
const TRIGGER_EARLY_MS = 5 * 60 * 1000;
const TRIGGER_LATE_MS = 15 * 60 * 1000;

export function isWithinQuietHours(localHour: number, startHour: number, endHour: number): boolean {
  if (startHour === endHour) return false;
  if (startHour < endHour) {
    return localHour >= startHour && localHour < endHour;
  }
  // Overnight quiet window (e.g. 22:00 -> 06:00)
  return localHour >= startHour || localHour < endHour;
}

function inWindow(now: number, triggerAt: number): boolean {
  const delta = now - triggerAt;
  return delta >= -TRIGGER_EARLY_MS && delta <= TRIGGER_LATE_MS;
}

export function findDueScheduledEvents(input: {
  deadlineMillis: number;
  hasTime: boolean;
  customRemindAtMillis: number;
  status: string;
  needsReview: boolean;
  timeZone: string;
  nowMillis: number;
  prefs?: NotificationPrefs;
}): DueEventCandidate[] {
  if (input.status !== "ACTIVE" || input.needsReview) {
    return [];
  }
  // Skip snoozed reminders while snooze timestamp is still in the future.
  if (input.customRemindAtMillis > input.nowMillis + TRIGGER_EARLY_MS) {
    return [];
  }

  const prefs = input.prefs ?? DEFAULT_NOTIFICATION_PREFS;
  const safeTz = normalizeTimeZone(input.timeZone);
  const localNow = getZonedParts(input.nowMillis, safeTz);
  const inQuietHours = isWithinQuietHours(localNow.hour, prefs.quietStartHour, prefs.quietEndHour);

  const events: DueEventCandidate[] = [];
  const deadline = input.deadlineMillis;
  const dueTimeStr = input.hasTime ? formatTimeInZone(deadline, safeTz) : "today";

  // Snooze wake-up alert fires even during quiet hours (explicitly requested by user).
  if (input.customRemindAtMillis > 0 && inWindow(input.nowMillis, input.customRemindAtMillis)) {
    events.push({
      eventType: "AT_DEADLINE",
      scheduledFor: input.customRemindAtMillis,
      timeLabel: input.hasTime ? `Snoozed reminder · due ${dueTimeStr}` : "Snoozed reminder"
    });
    return events;
  }

  // Exact deadline alerts bypass quiet hours so late-night submissions are never silently missed.
  if (input.hasTime && prefs.atDeadlineEnabled && inWindow(input.nowMillis, deadline)) {
    events.push({
      eventType: "AT_DEADLINE",
      scheduledFor: deadline,
      timeLabel: `Due now (${dueTimeStr})`
    });
  }

  // Respect user quiet hours for advance & summary reminders.
  if (inQuietHours) {
    return events;
  }

  // 1. Morning 6:30 AM summary on the due date
  if (prefs.morningEnabled) {
    const morningAt = computeMorning630Millis(deadline, safeTz);
    if (morningAt <= deadline && inWindow(input.nowMillis, morningAt)) {
      events.push({
        eventType: "MORNING",
        scheduledFor: morningAt,
        timeLabel: input.hasTime ? `Due today at ${dueTimeStr}` : "Due today"
      });
    }
  }

  // 2. 1 day before deadline
  if (prefs.oneDayEnabled) {
    const oneDayAt = deadline - DAY_MS;
    if (inWindow(input.nowMillis, oneDayAt)) {
      events.push({
        eventType: "ONE_DAY",
        scheduledFor: oneDayAt,
        timeLabel: input.hasTime ? `Due tomorrow at ${dueTimeStr}` : "Due tomorrow"
      });
    }
  }

  // 3. 2 hours before deadline (timed tasks only)
  if (input.hasTime && prefs.twoHoursEnabled) {
    const twoHrsAt = deadline - 2 * 60 * 60 * 1000;
    if (inWindow(input.nowMillis, twoHrsAt)) {
      events.push({
        eventType: "TWO_HOURS",
        scheduledFor: twoHrsAt,
        timeLabel: `Due in 2 hours (${dueTimeStr})`
      });
    }
  }

  // 4. Follow-up completion check 15 minutes after deadline (timed tasks only)
  if (input.hasTime && prefs.followupEnabled) {
    const followAt = deadline + 15 * 60 * 1000;
    if (inWindow(input.nowMillis, followAt)) {
      events.push({
        eventType: "FOLLOWUP",
        scheduledFor: followAt,
        timeLabel: "Completed? Tap Done or Snooze"
      });
    }
  }

  return events;
}
