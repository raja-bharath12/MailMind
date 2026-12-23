"use client";

import { useEffect, useState } from "react";
import { buildGoogleCalendarUrl } from "@/lib/calendar";
import { zonedDateTimeToUtcMillis } from "@/lib/timezone";
import type { ReminderDTO } from "@/lib/types";
import {
  CAT_LABELS,
  fmtDateOrDateTime,
  fmtShortDate,
  getGmailUrl,
  shortAccountLabel,
  splitHighlightParts,
  toDateInputValue,
  toDateTimeInputValue
} from "./format";

export default function ReminderDetailPanel({
  reminder,
  timeZone,
  primaryEmail,
  isMobile,
  onClose,
  onDone,
  onReopen,
  onSnooze,
  onNotDeadline,
  onConfirmTask,
  onMarkCorrect,
  onRemove,
  onOpenMail,
  onSaveDate,
  onSenderRule
}: {
  reminder: ReminderDTO;
  timeZone: string;
  primaryEmail: string;
  isMobile: boolean;
  onClose: () => void;
  onDone: (id: number) => void;
  onReopen: (id: number) => void;
  onSnooze: (id: number) => void;
  onNotDeadline: (id: number) => void;
  onConfirmTask: (id: number) => void;
  onMarkCorrect: (id: number) => void;
  onRemove: (id: number) => void;
  onOpenMail: (r: ReminderDTO) => void;
  onSaveDate: (id: number, deadlineMillis: number, hasTime: boolean) => Promise<void>;
  onSenderRule: (sender: string, rule: "MUTE" | "IMPORTANT") => void;
}) {
  const [editingDate, setEditingDate] = useState(false);
  const [dateOnly, setDateOnly] = useState(!reminder.hasTime);
  const [dateInput, setDateInput] = useState(toDateInputValue(reminder.deadlineMillis, timeZone));
  const [dateTimeInput, setDateTimeInput] = useState(toDateTimeInputValue(reminder.deadlineMillis, timeZone));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEditingDate(false);
    setDateOnly(!reminder.hasTime);
    setDateInput(toDateInputValue(reminder.deadlineMillis, timeZone));
    setDateTimeInput(toDateTimeInputValue(reminder.deadlineMillis, timeZone));
  }, [reminder.id, reminder.deadlineMillis, reminder.hasTime, timeZone]);

  const mailUrl = getGmailUrl(reminder.sourceType, reminder.sourceId, reminder.externalId);
  const calendarUrl = buildGoogleCalendarUrl({
    title: reminder.title,
    deadlineMillis: reminder.deadlineMillis,
    hasTime: reminder.hasTime,
    sourceSentence: reminder.sourceSentence,
    sender: reminder.sender,
    taskCategory: reminder.taskCategory,
    timeZone
  });
  const quoteParts = splitHighlightParts(reminder.sourceSentence);

  async function submitDateFix(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      let nextMillis: number | null = null;
      if (dateOnly) {
        const [y, m, d] = dateInput.split("-").map(Number);
        nextMillis = zonedDateTimeToUtcMillis(y, m, d, 23, 59, timeZone);
      } else {
        const [dPart, tPart] = dateTimeInput.split("T");
        const [y, m, d] = (dPart ?? "").split("-").map(Number);
        const [hr, min] = (tPart ?? "").split(":").map(Number);
        nextMillis = zonedDateTimeToUtcMillis(y, m, d, hr, min, timeZone);
      }
      if (nextMillis && Number.isFinite(nextMillis)) {
        await onSaveDate(reminder.id, nextMillis, !dateOnly);
        setEditingDate(false);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="detail-backdrop" onClick={onClose} />
      <aside className="detail-panel" role="dialog" aria-modal="true" aria-label="Reminder details">
        <div className="detail-handle" aria-hidden="true" />
        <div className="detail-head">
          <div className="tags">
            <span className={`tag ${reminder.priority}`}>{reminder.priority}</span>
            <span className="tag cat">{CAT_LABELS[reminder.taskCategory] ?? "Task"}</span>
            {reminder.needsReview && <span className="tag MEDIUM">Needs review</span>}
            {reminder.isCancelled && <span className="tag HIGH">Cancelled</span>}
            {reminder.reviewOutcome === "CORRECT" && <span className="tag LOW">Marked correct</span>}
            {reminder.sourceDeleted && <span className="tag src">Mail deleted</span>}
          </div>
          <button type="button" className="icon-close" aria-label="Close details" onClick={onClose}>
            &times;
          </button>
        </div>

        <div className="detail-body">
          <h2 className="detail-title">{reminder.title}</h2>

          <div className="detail-kv">
            <div>
              <span className="detail-k">Due</span>
              <strong className="detail-v">
                {fmtDateOrDateTime(reminder.deadlineMillis, reminder.hasTime, timeZone)}
                {!reminder.hasTime && <span className="detail-sub"> (date only)</span>}
              </strong>
            </div>
            <div>
              <span className="detail-k">From</span>
              <span className="detail-v">{reminder.sender || reminder.sourceId}</span>
            </div>
            <div>
              <span className="detail-k">Account</span>
              <span className="detail-v">{shortAccountLabel(reminder.sourceType, reminder.sourceId, primaryEmail)} · {reminder.sourceId}</span>
            </div>
            <div>
              <span className="detail-k">Confidence</span>
              <span className="detail-v">{reminder.confidence}%</span>
            </div>
          </div>

          {reminder.isCancelled && (
            <div className="detail-callout warn">
              <strong>Cancelled:</strong> A follow-up mail in this thread indicates this task or event may be cancelled. Verify in Gmail or remove it.
            </div>
          )}

          {reminder.deadlineChangedAt > 0 && reminder.previousDeadlineMillis > 0 && !reminder.isCancelled && (
            <div className="detail-callout">
              <strong>Date changed:</strong> Moved from {fmtShortDate(reminder.previousDeadlineMillis, timeZone)} to{" "}
              {fmtDateOrDateTime(reminder.deadlineMillis, reminder.hasTime, timeZone)}.
            </div>
          )}

          {reminder.needsReview && reminder.reviewReason && (
            <div className="detail-callout warn">
              <strong>Why it needs review:</strong> {reminder.reviewReason}
            </div>
          )}

          {quoteParts.length > 0 && (
            <div className="detail-quote-wrap">
              <div className="detail-k">Extracted deadline line</div>
              <p className="detail-quote">
                &ldquo;
                {quoteParts.map((part, idx) =>
                  part.highlight ? (
                    <mark key={idx} className="date-mark">{part.text}</mark>
                  ) : (
                    <span key={idx}>{part.text}</span>
                  )
                )}
                &rdquo;
              </p>
            </div>
          )}

          {reminder.checklist && reminder.checklist.length > 0 && (
            <div className="detail-quote-wrap">
              <div className="detail-k">Action checklist</div>
              <ul className="checklist-box">
                {reminder.checklist.map((item, idx) => (
                  <li key={idx}>
                    {item.url ? (
                      <a href={item.url} target="_blank" rel="noopener noreferrer">{item.label}</a>
                    ) : (
                      <span>{item.label}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {editingDate && (
            <form className="fix-date-box" onSubmit={(e) => void submitDateFix(e)}>
              <label className="mail-toggle" style={{ marginBottom: 8 }}>
                <input
                  type="checkbox"
                  checked={dateOnly}
                  onChange={(e) => setDateOnly(e.target.checked)}
                />
                No specific time (date only)
              </label>
              {dateOnly ? (
                <input
                  type="date"
                  required
                  value={dateInput}
                  onChange={(e) => setDateInput(e.target.value)}
                />
              ) : (
                <input
                  type="datetime-local"
                  required
                  value={dateTimeInput}
                  onChange={(e) => setDateTimeInput(e.target.value)}
                />
              )}
              <div className="fix-date-actions">
                <button type="button" className="btn btn-sm" onClick={() => setEditingDate(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                  {saving ? "Saving…" : "Save date"}
                </button>
              </div>
            </form>
          )}

          <div className="detail-actions-grid">
            {reminder.needsReview ? (
              <>
                <button type="button" className="btn btn-primary" onClick={() => { onConfirmTask(reminder.id); onClose(); }}>
                  This is a task
                </button>
                <button type="button" className="btn" onClick={() => { onNotDeadline(reminder.id); onClose(); }}>
                  Not important
                </button>
              </>
            ) : reminder.status === "DONE" ? (
              <button type="button" className="btn btn-primary" onClick={() => { onReopen(reminder.id); onClose(); }}>
                Reopen task
              </button>
            ) : (
              <>
                <button type="button" className="btn btn-primary" onClick={() => { onDone(reminder.id); onClose(); }}>
                  Mark done
                </button>
                <button type="button" className="btn" onClick={() => { onSnooze(reminder.id); onClose(); }}>
                  Snooze 1 hour
                </button>
              </>
            )}

            {mailUrl && (
              isMobile ? (
                <button type="button" className="btn" onClick={() => onOpenMail(reminder)}>
                  Open mail
                </button>
              ) : (
                <>
                  <a className="btn" href={mailUrl} target="_blank" rel="noopener noreferrer">
                    Open in Gmail
                  </a>
                  <button type="button" className="btn" onClick={() => onOpenMail(reminder)}>
                    Preview mail
                  </button>
                </>
              )
            )}

            <button type="button" className="btn" onClick={() => setEditingDate((v) => !v)}>
              Fix date
            </button>
            <a className="btn" href={calendarUrl} target="_blank" rel="noopener noreferrer">
              Add to Calendar
            </a>
          </div>

          <div className="detail-secondary-actions">
            {reminder.reviewOutcome !== "CORRECT" && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onMarkCorrect(reminder.id)}
              >
                Correct
              </button>
            )}
            {!reminder.needsReview && reminder.status !== "DONE" && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => { onNotDeadline(reminder.id); onClose(); }}
              >
                Not important
              </button>
            )}
            {reminder.sender && reminder.sourceType === "EMAIL" && (
              <>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => { onSenderRule(reminder.sender, "IMPORTANT"); onClose(); }}
                >
                  Always important
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger-ghost"
                  onClick={() => { onSenderRule(reminder.sender, "MUTE"); onClose(); }}
                >
                  Mute sender
                </button>
              </>
            )}
            <button
              type="button"
              className="btn btn-sm btn-danger-ghost push"
              onClick={() => { onRemove(reminder.id); onClose(); }}
            >
              Remove
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
