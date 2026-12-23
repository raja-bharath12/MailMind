"use client";

import type { MailDetailState } from "./types_ui";
import { fmtDateOrDateTime } from "./format";

export default function MailViewerModal({
  mailDetail,
  timeZone,
  isMobile,
  onClose,
  onMarkDone,
  onSenderRule
}: {
  mailDetail: MailDetailState | null;
  timeZone: string;
  isMobile: boolean;
  onClose: () => void;
  onMarkDone: (reminderId: number) => void;
  onSenderRule: (sender: string, rule: "MUTE" | "IMPORTANT") => void;
}) {
  if (!mailDetail || !mailDetail.open) return null;

  return (
    <div className="modal-backdrop mail-modal-backdrop" onClick={onClose}>
      <div className="mail-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="mail-modal-head">
          <button
            type="button"
            className="mail-back-btn"
            aria-label="Back to MailMind"
            onClick={onClose}
          >
            &larr; Back
          </button>
          <h2>{mailDetail.subject}</h2>
          <button type="button" className="icon-close" aria-label="Close email" onClick={onClose}>
            &times;
          </button>
        </div>
        <div className="mail-modal-meta">
          <span><strong>From:</strong> {mailDetail.sender}</span>
          {mailDetail.to && <span><strong>To:</strong> {mailDetail.to}</span>}
          {mailDetail.receivedAtMillis > 0 && (
            <span>
              <strong>Date:</strong> {fmtDateOrDateTime(mailDetail.receivedAtMillis, true, timeZone)}
              {mailDetail.messageCount > 1 ? ` · ${mailDetail.messageCount} messages in thread` : ""}
            </span>
          )}
        </div>
        <div
          className="mail-modal-body html-mode"
          style={
            mailDetail.loading || mailDetail.error || !mailDetail.htmlBody
              ? { padding: "18px 20px", overflowY: "auto", background: "var(--surface)" }
              : undefined
          }
        >
          {mailDetail.loading ? (
            "Opening email from Gmail…"
          ) : mailDetail.error ? (
            mailDetail.error
          ) : mailDetail.htmlBody ? (
            <iframe
              className="mail-html-frame"
              title={mailDetail.subject}
              sandbox="allow-popups allow-popups-to-escape-sandbox"
              referrerPolicy="no-referrer"
              srcDoc={mailDetail.htmlBody}
            />
          ) : (
            mailDetail.body || "(Empty email body)"
          )}
        </div>
        <div className="mail-modal-foot">
          {mailDetail.reminderId && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                const id = mailDetail.reminderId!;
                onClose();
                onMarkDone(id);
              }}
            >
              Mark done
            </button>
          )}
          {mailDetail.sender && (
            <>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const s = mailDetail.sender;
                  onClose();
                  onSenderRule(s, "IMPORTANT");
                }}
              >
                Always important
              </button>
              <button
                type="button"
                className="btn btn-danger-ghost"
                onClick={() => {
                  const s = mailDetail.sender;
                  onClose();
                  onSenderRule(s, "MUTE");
                }}
              >
                Mute sender
              </button>
            </>
          )}
          {!isMobile && mailDetail.gmailExactUrl && (
            <a
              className="btn btn-primary"
              href={mailDetail.gmailExactUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open in Gmail
            </a>
          )}
          <button type="button" className="btn push" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
