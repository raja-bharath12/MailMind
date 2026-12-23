import { addDaysToYmd, formatYmdInZone, getZonedParts } from "./timezone";
import type { TaskCategory } from "./types";

function toGoogleUtcStamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function toAllDayStamp(ymd: string): string {
  return ymd.replace(/-/g, "");
}

export function buildGoogleCalendarUrl(input: {
  title: string;
  deadlineMillis: number;
  hasTime: boolean;
  sourceSentence?: string;
  sender?: string;
  taskCategory?: TaskCategory | string;
  timeZone: string;
  fallbackOffsetMinutes?: number;
}): string {
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: input.title.trim() || "MailMind deadline"
  });

  if (input.hasTime) {
    const startMs = input.deadlineMillis;
    const endMs = startMs + 60 * 60 * 1000;
    params.set("dates", `${toGoogleUtcStamp(startMs)}/${toGoogleUtcStamp(endMs)}`);
    params.set("ctz", input.timeZone);
  } else {
    const ymd = formatYmdInZone(input.deadlineMillis, input.timeZone, input.fallbackOffsetMinutes);
    const [y, m, d] = ymd.split("-").map(Number);
    const next = addDaysToYmd(y, m, d, 1);
    const nextYmd = `${next.year}-${String(next.month).padStart(2, "0")}-${String(next.day).padStart(2, "0")}`;
    params.set("dates", `${toAllDayStamp(ymd)}/${toAllDayStamp(nextYmd)}`);
  }

  const detailsParts: string[] = [];
  if (input.sourceSentence) detailsParts.push(input.sourceSentence);
  if (input.sender) detailsParts.push(`From: ${input.sender}`);
  detailsParts.push("Added from MailMind");
  params.set("details", detailsParts.join("\n\n"));

  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function getLocalIsoDate(utcMillis: number, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} {
  const p = getZonedParts(utcMillis, timeZone);
  return { year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute };
}
