"use client";

import type { RankedTask } from "@/lib/prioritize";
import { fmtRowDateColumn } from "./format";

export default function DoTheseFirst({
  ranked,
  now,
  timeZone,
  onSelect,
  onDone
}: {
  ranked: RankedTask[];
  now: number;
  timeZone: string;
  onSelect: (id: number) => void;
  onDone: (id: number) => void;
}) {
  if (ranked.length === 0) return null;

  return (
    <section className="priority-strip" aria-label="Do these first">
      <div className="priority-strip-head">
        <h3>Do these first</h3>
        <span>Top {ranked.length} by urgency, impact, sender &amp; effort</span>
      </div>
      <div className="priority-grid">
        {ranked.map((item, idx) => {
          const dateCol = fmtRowDateColumn(item.reminder, now, timeZone);
          return (
            <div
              key={item.reminder.id}
              className="priority-card"
              role="button"
              tabIndex={0}
              onClick={() => onSelect(item.reminder.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelect(item.reminder.id);
                }
              }}
            >
              <div className="priority-card-top">
                <span className="priority-rank">#{idx + 1}</span>
                <span className={`priority-due ${dateCol.tone}`}>{dateCol.text}</span>
              </div>
              <div className="priority-title">{item.reminder.title}</div>
              <div className="priority-reason">{item.reason}</div>
              <div className="priority-foot" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  className="btn btn-sm btn-row"
                  onClick={() => onDone(item.reminder.id)}
                >
                  Done
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
