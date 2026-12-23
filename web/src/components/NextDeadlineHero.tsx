"use client";

import type { ReminderDTO } from "@/lib/types";
import { cleanDisplayText, fmtHeroEyebrow, getGmailUrl } from "./format";

export default function NextDeadlineHero({
  reminder,
  now,
  timeZone,
  isMobile,
  onMarkDone,
  onSnooze,
  onNotImportant,
  onOpenMail,
  onSelect
}: {
  reminder: ReminderDTO;
  now: number;
  timeZone: string;
  isMobile: boolean;
  onMarkDone: (id: number) => void;
  onSnooze: (id: number) => void;
  onNotImportant: (id: number) => void;
  onOpenMail: (r: ReminderDTO) => void;
  onSelect: (r: ReminderDTO) => void;
}) {
  const mailUrl = getGmailUrl(reminder.sourceType, reminder.sourceId, reminder.externalId);
  const eyebrow = fmtHeroEyebrow(reminder, now, timeZone);

  return (
    <section
      className="hero-card"
      aria-label="Next deadline"
      onClick={() => onSelect(reminder)}
      style={{ cursor: "pointer" }}
    >
      <div className="hero-eyebrow">{eyebrow}</div>
      <h2 className="hero-title">{reminder.title}</h2>
      {reminder.sourceSentence && (
        <p className="hero-quote">&ldquo;{cleanDisplayText(reminder.sourceSentence)}&rdquo;</p>
      )}
      <div className="hero-actions" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="btn btn-amber" onClick={() => onMarkDone(reminder.id)}>
          Mark done
        </button>
        {mailUrl && (
          isMobile ? (
            <button type="button" className="btn btn-hero-ghost" onClick={() => onOpenMail(reminder)}>
              Open mail
            </button>
          ) : (
            <a
              className="btn btn-hero-ghost"
              href={mailUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open mail
            </a>
          )
        )}
        <button
          type="button"
          className="btn btn-hero-ghost hero-snooze"
          onClick={() => onSnooze(reminder.id)}
        >
          Snooze 1 hour
        </button>
        <button
          type="button"
          className="btn btn-hero-muted"
          onClick={() => onNotImportant(reminder.id)}
        >
          Not important
        </button>
      </div>
    </section>
  );
}
