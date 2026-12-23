export const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_TIMEZONE = "UTC";

export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string") return false;
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 64) return false;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

export function normalizeTimeZone(tz: unknown, fallbackOffsetMinutes?: number): string {
  if (isValidTimeZone(tz)) {
    return tz.trim();
  }
  if (typeof fallbackOffsetMinutes === "number" && Number.isFinite(fallbackOffsetMinutes)) {
    const clamped = Math.max(-840, Math.min(840, Math.trunc(fallbackOffsetMinutes)));
    if (clamped === -330) return "Asia/Kolkata";
    if (clamped === 0) return "UTC";
  }
  return DEFAULT_TIMEZONE;
}

export interface LocalDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  second: number; // 0-59
  weekday: number; // 0 (Sun) - 6 (Sat)
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour12: false,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

export function getZonedParts(utcMillis: number, timeZone: string): LocalDateParts {
  const safeTz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const parts = getPartsFormatter(safeTz).formatToParts(new Date(utcMillis));
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const rawHour = Number(map.hour ?? "0");
  return {
    year: Number(map.year ?? "1970"),
    month: Number(map.month ?? "1"),
    day: Number(map.day ?? "1"),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: Number(map.minute ?? "0"),
    second: Number(map.second ?? "0"),
    weekday: WEEKDAY_MAP[map.weekday ?? "Sun"] ?? 0
  };
}

/**
 * Computes the timezone offset in minutes behind UTC at a specific instant,
 * matching JS Date#getTimezoneOffset() sign convention (IST UTC+5:30 => -330).
 */
export function getOffsetMinutesAt(utcMillis: number, timeZone: string): number {
  const safeTz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const p = getZonedParts(utcMillis, safeTz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const roundedUtc = Math.floor(utcMillis / 1000) * 1000;
  return Math.round((roundedUtc - asUtc) / 60_000);
}

/**
 * Converts a wall-clock date/time in an IANA timezone (or fixed tzOffset fallback)
 * into an exact UTC epoch millisecond timestamp.
 */
export function zonedDateTimeToUtcMillis(
  year: number,
  month: number, // 1-12
  day: number, // 1-31
  hour: number, // 0-23
  minute: number, // 0-59
  timeZone: string,
  fallbackOffsetMinutes?: number
): number | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return null;
  }

  const guessUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);

  if (isValidTimeZone(timeZone)) {
    // Two-pass adjustment handles DST transitions accurately.
    const offset1 = getOffsetMinutesAt(guessUtc, timeZone);
    const pass1 = guessUtc + offset1 * 60_000;
    const offset2 = getOffsetMinutesAt(pass1, timeZone);
    return guessUtc + offset2 * 60_000;
  }

  const offset = typeof fallbackOffsetMinutes === "number" && Number.isFinite(fallbackOffsetMinutes)
    ? Math.max(-840, Math.min(840, Math.trunc(fallbackOffsetMinutes)))
    : 0;
  return guessUtc + offset * 60_000;
}

export function formatYmdInZone(utcMillis: number, timeZone: string, fallbackOffsetMinutes?: number): string {
  if (isValidTimeZone(timeZone)) {
    const p = getZonedParts(utcMillis, timeZone);
    return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  }
  const offset = typeof fallbackOffsetMinutes === "number" && Number.isFinite(fallbackOffsetMinutes)
    ? Math.max(-840, Math.min(840, Math.trunc(fallbackOffsetMinutes)))
    : 0;
  const shifted = new Date(utcMillis - offset * 60_000);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
}

export function startOfDayInZone(utcMillis: number, timeZone: string, fallbackOffsetMinutes?: number): number {
  if (isValidTimeZone(timeZone)) {
    const p = getZonedParts(utcMillis, timeZone);
    return zonedDateTimeToUtcMillis(p.year, p.month, p.day, 0, 0, timeZone) ?? utcMillis;
  }
  const offset = typeof fallbackOffsetMinutes === "number" && Number.isFinite(fallbackOffsetMinutes)
    ? Math.max(-840, Math.min(840, Math.trunc(fallbackOffsetMinutes)))
    : 0;
  const shifted = new Date(utcMillis - offset * 60_000);
  return Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) + offset * 60_000;
}

export function addDaysToYmd(year: number, month: number, day: number, deltaDays: number): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function formatTimeInZone(utcMillis: number, timeZone: string, fallbackOffsetMinutes?: number): string {
  const safeTz = normalizeTimeZone(timeZone, fallbackOffsetMinutes);
  if (isValidTimeZone(safeTz)) {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: safeTz,
      hour: "numeric",
      minute: "2-digit",
      hour12: true
    }).format(new Date(utcMillis));
  }
  return new Date(utcMillis).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

export function formatShortDateInZone(utcMillis: number, timeZone: string, fallbackOffsetMinutes?: number): string {
  const safeTz = normalizeTimeZone(timeZone, fallbackOffsetMinutes);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: safeTz,
    month: "short",
    day: "numeric"
  }).format(new Date(utcMillis));
}

export function formatDateOrDateTimeInZone(
  utcMillis: number,
  hasTime: boolean,
  timeZone: string,
  fallbackOffsetMinutes?: number
): string {
  const safeTz = normalizeTimeZone(timeZone, fallbackOffsetMinutes);
  if (!hasTime) {
    return formatShortDateInZone(utcMillis, safeTz);
  }
  return new Intl.DateTimeFormat("en-US", {
    timeZone: safeTz,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  }).format(new Date(utcMillis));
}

export function getDayIndexInZone(utcMillis: number, timeZone: string, fallbackOffsetMinutes?: number): { day: number; monthIndex: number } {
  if (isValidTimeZone(timeZone)) {
    const p = getZonedParts(utcMillis, timeZone);
    return { day: p.day, monthIndex: p.month - 1 };
  }
  const offset = typeof fallbackOffsetMinutes === "number" && Number.isFinite(fallbackOffsetMinutes)
    ? Math.max(-840, Math.min(840, Math.trunc(fallbackOffsetMinutes)))
    : 0;
  const shifted = new Date(utcMillis - offset * 60_000);
  return { day: shifted.getUTCDate(), monthIndex: shifted.getUTCMonth() };
}
