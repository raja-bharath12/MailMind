"use client";

import { extractAmount } from "@/lib/categories";
import type { ReminderDTO } from "@/lib/types";
import { fmtRowDateColumn, fmtShortDate, shortAccountLabel } from "./format";

export default function ReminderRow({
  reminder,
  now,
  timeZone,
  primaryEmail,
  highlighted,
  onSelect,
  onDone,
  onNotImportant,
  onReopen
}: {
  reminder: ReminderDTO & { mergedCount?: number };
  now: number;
  timeZone: string;
  primaryEmail: string;
  highlighted?: boolean;
  onSelect: (r: ReminderDTO) => void;
  onDone: (id: number) => void;
  onNotImportant?: (id: number) => void;
  onReopen?: (id: number) => void;
}) {
  const isDone = reminder.status === "DONE";
  const dateCol = fmtRowDateColumn(reminder, now, timeZone);
  const amount = extractAmount(`${reminder.title} ${reminder.sourceSentence}`);
  const acctLabel = shortAccountLabel(reminder.sourceType, reminder.sourceId, primaryEmail);
  const metaParts: string[] = [];
  if (amount) metaParts.push(amount);
  else if (reminder.sender && reminder.sender !== reminder.sourceId) metaParts.push(reminder.sender);
  metaParts.push(acctLabel);

  return (
    <div
      id={`reminder-${reminder.id}`}
      className={`task-row ${highlighted ? "highlighted" : ""} ${isDone ? "is-done" : ""}`}
      role="button"
      tabIndex={0}
      onClick={() => onSelect(reminder)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(reminder);
        }
      }}
    >
      <div className={`task-date ${isDone ? "done" : dateCol.tone}`}>
        {isDone ? fmtShortDate(reminder.completedAtMillis || reminder.deadlineMillis, timeZone) : dateCol.text}
      </div>

      <div className="task-body">
        <div className="task-title">{reminder.title}</div>
        <div className="task-meta">
          <span>{metaParts.join(" · ")}</span>
          {!isDone && reminder.priority === "HIGH" && dateCol.tone !== "overdue" && (
            <span className="inline-pill high">Urgent</span>
          )}
          {reminder.isCancelled && (
            <span className="inline-pill high">Cancelled</span>
          )}
          {reminder.deadlineChangedAt > 0 && reminder.previousDeadlineMillis > 0 && !reminder.isCancelled && (
            <span className="inline-pill info">Date changed</span>
          )}
          {(reminder.mergedCount ?? 0) > 0 && (
            <span className="inline-pill">+{reminder.mergedCount} merged</span>
          )}
        </div>
      </div>

      <div className="task-action" onClick={(e) => e.stopPropagation()}>
        {isDone ? (
          onReopen && (
            <button type="button" className="btn btn-row" onClick={() => onReopen(reminder.id)}>
              Undo
            </button>
          )
        ) : (
          <>
            {onNotImportant && (
              <button
                type="button"
                className="btn btn-row-ghost"
                aria-label={`Mark ${reminder.title} as not important`}
                onClick={() => onNotImportant(reminder.id)}
              >
                Not important
              </button>
            )}
            <button type="button" className="btn btn-row" onClick={() => onDone(reminder.id)}>
              Done
            </button>
          </>
        )}
      </div>
    </div>
  );
}
