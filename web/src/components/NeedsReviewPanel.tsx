"use client";

import type { ReminderDTO } from "@/lib/types";
import { fmtShortDate } from "./format";

export function RightRailPanels({
  reviewItems,
  dateChangedItems,
  timeZone,
  onConfirmTask,
  onNotDeadline,
  onOpenMail,
  onSeeAllReview
}: {
  reviewItems: ReminderDTO[];
  dateChangedItems: ReminderDTO[];
  timeZone: string;
  onConfirmTask: (id: number) => void;
  onNotDeadline: (id: number) => void;
  onOpenMail: (r: ReminderDTO) => void;
  onSeeAllReview: () => void;
}) {
  return (
    <aside className="right-rail" aria-label="Needs review and updates">
      <div className="rail-section">
        <div className="rail-head">
          <h3>Needs review</h3>
          {reviewItems.length > 2 && (
            <button type="button" className="rail-link" onClick={onSeeAllReview}>
              All ({reviewItems.length})
            </button>
          )}
        </div>
        {reviewItems.length === 0 ? (
          <div className="rail-card muted">
            <p className="rail-desc">All caught up. Uncertain emails appear here without triggering alerts.</p>
          </div>
        ) : (
          reviewItems.slice(0, 2).map((item) => (
            <div key={item.id} className="rail-card">
              <div className="rail-title">{item.title}</div>
              <p className="rail-desc">
                {item.reviewReason || "Has a date, but looks uncertain."}
              </p>
              <div className="rail-actions">
                <button type="button" className="btn rail-btn" onClick={() => onNotDeadline(item.id)}>
                  Not a deadline
                </button>
                <button type="button" className="btn rail-btn" onClick={() => onConfirmTask(item.id)}>
                  This is a task
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {dateChangedItems.length > 0 && (
        <div className="rail-section">
          <div className="rail-head">
            <h3>Date changed</h3>
          </div>
          {dateChangedItems.slice(0, 2).map((item) => (
            <div key={item.id} className="rail-card">
              <div className="rail-title">{item.title}</div>
              <p className="rail-desc">
                Moved from {fmtShortDate(item.previousDeadlineMillis, timeZone)} to{" "}
                {fmtShortDate(item.deadlineMillis, timeZone)}.
              </p>
              <button type="button" className="rail-link" onClick={() => onOpenMail(item)}>
                See the mail
              </button>
            </div>
          ))}
        </div>
      )}
    </aside>
  );
}
