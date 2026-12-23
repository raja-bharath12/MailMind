"use client";

import { useMemo, useState } from "react";
import { buildGoogleCalendarUrl } from "@/lib/calendar";
import { formatYmdInZone, getZonedParts } from "@/lib/timezone";
import type { ReminderDTO } from "@/lib/types";
import { fmtDateOrDateTime } from "./format";

export default function CalendarView({
  reminders,
  timeZone,
  onSelectTask,
  onDone
}: {
  reminders: ReminderDTO[];
  timeZone: string;
  onSelectTask: (id: number) => void;
  onDone: (id: number) => void;
}) {
  const nowParts = getZonedParts(Date.now(), timeZone);
  const [year, setYear] = useState(nowParts.year);
  const [month, setMonth] = useState(nowParts.month); // 1-12
  const todayYmd = formatYmdInZone(Date.now(), timeZone);
  const [selectedYmd, setSelectedYmd] = useState(todayYmd);

  const byDay = useMemo(() => {
    const map = new Map<string, ReminderDTO[]>();
    for (const r of reminders) {
      if (r.status === "DISMISSED" || r.needsReview || r.isCancelled) continue;
      const ymd = formatYmdInZone(r.deadlineMillis, timeZone);
      const list = map.get(ymd) ?? [];
      list.push(r);
      map.set(ymd, list);
    }
    return map;
  }, [reminders, timeZone]);

  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0=Sun
  const startOffset = (firstDow + 6) % 7; // Mon=0
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const monthLabel = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(
    new Date(Date.UTC(year, month - 1, 15))
  );

  function shiftMonth(delta: number) {
    const next = new Date(Date.UTC(year, month - 1 + delta, 1));
    setYear(next.getUTCFullYear());
    setMonth(next.getUTCMonth() + 1);
  }

  const cells: Array<{ day: number | null; ymd: string }> = [];
  for (let i = 0; i < startOffset; i++) cells.push({ day: null, ymd: `pad-${i}` });
  for (let d = 1; d <= daysInMonth; d++) {
    const ymd = `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    cells.push({ day: d, ymd });
  }

  const selectedItems = (byDay.get(selectedYmd) ?? []).sort((a, b) => a.deadlineMillis - b.deadlineMillis);

  return (
    <section className="calendar-layout" aria-label="Deadline calendar">
      <div className="v2-card">
        <div className="cal-head">
          <button type="button" className="btn btn-sm" onClick={() => shiftMonth(-1)} aria-label="Previous month">
            &larr;
          </button>
          <h3>{monthLabel}</h3>
          <button type="button" className="btn btn-sm" onClick={() => shiftMonth(1)} aria-label="Next month">
            &rarr;
          </button>
        </div>

        <div className="cal-weekdays">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
            <span key={d}>{d}</span>
          ))}
        </div>

        <div className="cal-grid">
          {cells.map((cell) => {
            if (cell.day === null) return <div key={cell.ymd} className="cal-cell empty" />;
            const items = byDay.get(cell.ymd) ?? [];
            const hasOverdue = items.some((r) => r.status === "ACTIVE" && r.deadlineMillis < Date.now());
            const isToday = cell.ymd === todayYmd;
            const isSelected = cell.ymd === selectedYmd;
            return (
              <button
                key={cell.ymd}
                type="button"
                className={`cal-cell ${isToday ? "today" : ""} ${isSelected ? "selected" : ""}`}
                onClick={() => setSelectedYmd(cell.ymd)}
                aria-label={`${cell.ymd}: ${items.length} deadlines`}
              >
                <span className="cal-day-num">{cell.day}</span>
                {items.length > 0 && (
                  <span className={`cal-count ${hasOverdue ? "overdue" : ""}`}>{items.length}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="v2-card">
        <div className="v2-card-head">
          <h3>{selectedYmd === todayYmd ? "Today's deadlines" : `Deadlines on ${selectedYmd}`}</h3>
        </div>
        {selectedItems.length === 0 ? (
          <p className="v2-empty-sm">No deadlines scheduled on this date.</p>
        ) : (
          <div className="cal-day-list">
            {selectedItems.map((r) => {
              const gcal = buildGoogleCalendarUrl({
                title: r.title,
                deadlineMillis: r.deadlineMillis,
                hasTime: r.hasTime,
                sourceSentence: r.sourceSentence,
                sender: r.sender,
                taskCategory: r.taskCategory,
                timeZone
              });
              return (
                <div key={r.id} className="cal-task-item" onClick={() => onSelectTask(r.id)}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className={`task-title ${r.status === "DONE" ? "strike" : ""}`}>{r.title}</div>
                    <div className="task-meta">
                      {fmtDateOrDateTime(r.deadlineMillis, r.hasTime, timeZone)} · {r.sender || r.sourceId}
                    </div>
                  </div>
                  <div className="cal-task-actions" onClick={(e) => e.stopPropagation()}>
                    <a className="btn btn-sm" href={gcal} target="_blank" rel="noopener noreferrer">
                      Calendar
                    </a>
                    {r.status !== "DONE" && (
                      <button type="button" className="btn btn-sm btn-row" onClick={() => onDone(r.id)}>
                        Done
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
