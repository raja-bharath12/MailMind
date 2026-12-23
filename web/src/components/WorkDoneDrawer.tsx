"use client";

import type { WorkDoneResponse } from "./types_ui";
import { CAT_LABELS, fmtDateOrDateTime } from "./format";

export default function WorkDoneDrawer({
  open,
  allDoneCount,
  chartRange,
  chartValue,
  workDone,
  timeZone,
  onClose,
  onChangeRange,
  onChangeValue,
  onDone,
  onReopen,
  onRemove
}: {
  open: boolean;
  allDoneCount: number;
  chartRange: "day" | "month" | "year";
  chartValue: string;
  workDone: WorkDoneResponse | null;
  timeZone: string;
  onClose: () => void;
  onChangeRange: (range: "day" | "month" | "year") => void;
  onChangeValue: (val: string) => void;
  onDone: (id: number) => void;
  onReopen: (id: number) => void;
  onRemove: (id: number) => void;
}) {
  if (!open) return null;

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" aria-label="Work Done Chart">
        <div className="drawer-head">
          <div>
            <strong>Work Done</strong>
            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
              Total completed: {workDone?.allCompletedTotal ?? allDoneCount}
            </div>
          </div>
          <button type="button" className="btn" onClick={onClose}>Close</button>
        </div>
        <div className="drawer-body">
          <div className="seg">
            {(["day", "month", "year"] as const).map((r) => (
              <button
                key={r}
                type="button"
                className={chartRange === r ? "active" : ""}
                onClick={() => onChangeRange(r)}
              >
                {r[0].toUpperCase() + r.slice(1)}
              </button>
            ))}
          </div>
          <div className="picker-row">
            {chartRange === "day" && (
              <input type="date" value={chartValue} onChange={(e) => onChangeValue(e.target.value)} />
            )}
            {chartRange === "month" && (
              <input type="month" value={chartValue} onChange={(e) => onChangeValue(e.target.value)} />
            )}
            {chartRange === "year" && (
              <select value={chartValue} onChange={(e) => onChangeValue(e.target.value)}>
                <option value="2025">2025</option>
                <option value="2026">2026</option>
                <option value="2027">2027</option>
              </select>
            )}
          </div>
          {workDone && (
            <>
              <div className="chart-box">
                <div style={{ fontWeight: 700, marginBottom: 10 }}>
                  {workDone.completed} / {workDone.total} completed ({workDone.pct}%)
                </div>
                <svg width="100%" height="150" viewBox="0 0 360 150">
                  <line x1="8" y1="126" x2="352" y2="126" stroke="var(--border-strong)" strokeWidth="1" />
                  {(() => {
                    const maxV = Math.max(1, ...workDone.buckets.map((b) => b.completed + b.pending + b.overdue));
                    const slot = 344 / Math.max(1, workDone.buckets.length);
                    const bw = Math.min(34, slot * 0.56);
                    return workDone.buckets.map((b, i) => {
                      const x = 8 + i * slot + (slot - bw) / 2;
                      let y = 126;
                      const scale = 104 / maxV;
                      const parts: Array<[number, string]> = [
                        [b.completed, "var(--low)"],
                        [b.pending, "var(--primary)"],
                        [b.overdue, "var(--high)"]
                      ];
                      return (
                        <g key={`${b.label}-${i}`}>
                          {parts.map(([val, col], pi) => {
                            const h = val * scale;
                            if (h <= 0) return null;
                            y -= h;
                            return <rect key={pi} x={x} y={y} width={bw} height={h} rx="3" fill={col} />;
                          })}
                          <text x={x + bw / 2} y="143" textAnchor="middle" fontSize="11" fill="var(--text-muted)">
                            {b.label}
                          </text>
                        </g>
                      );
                    });
                  })()}
                </svg>
                <div className="chart-legend">
                  <span><i className="legend-dot" style={{ background: "var(--low)" }} />Completed ({workDone.completed})</span>
                  <span><i className="legend-dot" style={{ background: "var(--primary)" }} />Pending ({workDone.pending})</span>
                  <span><i className="legend-dot" style={{ background: "var(--high)" }} />Overdue ({workDone.overdue})</span>
                </div>
              </div>
              {workDone.tasks.length === 0 ? (
                <div style={{ fontSize: 13, color: "var(--text-muted)", textAlign: "center", padding: "12px 0" }}>
                  No tasks recorded for this period yet. Mark any task Done to see it tracked here.
                </div>
              ) : (
                workDone.tasks.map((t) => (
                  <div key={t.id} className="drawer-task">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 650, fontSize: 13.5, textDecoration: t.status === "DONE" ? "line-through" : "none" }}>
                        {t.title}
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                        {CAT_LABELS[t.taskCategory] ?? "Task"} ·{" "}
                        {t.status === "DONE" && t.completedAtMillis
                          ? `Done ${fmtDateOrDateTime(t.completedAtMillis, true, timeZone)}`
                          : fmtDateOrDateTime(t.deadlineMillis, true, timeZone)}
                      </div>
                    </div>
                    {t.status !== "DONE" ? (
                      <button type="button" className="btn btn-sm" onClick={() => onDone(t.id)}>Done</button>
                    ) : (
                      <button type="button" className="btn btn-sm" onClick={() => onReopen(t.id)}>Undo</button>
                    )}
                    <button type="button" className="btn btn-danger-ghost btn-sm" onClick={() => onRemove(t.id)}>Remove</button>
                  </div>
                ))
              )}
            </>
          )}
        </div>
      </aside>
    </>
  );
}
