"use client";

import { useEffect, useRef, useState } from "react";
import type { MailDetailState } from "./types_ui";
import { fmtDateOrDateTime } from "./format";

function extractReplyTo(raw: string): string {
  const m = raw.match(/<([^>]+)>/);
  return (m ? m[1] : raw).trim();
}

export default function MailViewerModal({
  mailDetail,
  accountEmail,
  sendEnabled,
  timeZone,
  isMobile,
  onClose,
  onMarkDone,
  onSenderRule
}: {
  mailDetail: MailDetailState | null;
  accountEmail?: string;
  sendEnabled?: boolean;
  timeZone: string;
  isMobile: boolean;
  onClose: () => void;
  onMarkDone: (reminderId: number) => void;
  onSenderRule: (sender: string, rule: "MUTE" | "IMPORTANT") => void;
}) {
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyTo, setReplyTo] = useState("");
  const [replyText, setReplyText] = useState("");
  const [replyConfirmed, setReplyConfirmed] = useState(false);
  const [sending, setSending] = useState(false);
  const [replyStatus, setReplyStatus] = useState("");
  const [needsScope, setNeedsScope] = useState(false);
  const replyFormRef = useRef<HTMLFormElement | null>(null);

  useEffect(() => {
    setReplyOpen(false);
    setReplyTo(mailDetail?.sender ? extractReplyTo(mailDetail.sender) : "");
    setReplyText("");
    setReplyConfirmed(false);
    setReplyStatus("");
    setNeedsScope(false);
  }, [mailDetail?.threadId, mailDetail?.sender, mailDetail?.subject]);

  useEffect(() => {
    if (!mailDetail?.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mailDetail?.open, onClose]);

  useEffect(() => {
    if (replyOpen && replyFormRef.current) {
      replyFormRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [replyOpen]);

  if (!mailDetail || !mailDetail.open) return null;

  const targetAccount = mailDetail.accountEmail || accountEmail || "";
  const mailtoSubject = mailDetail.subject.toLowerCase().startsWith("re:")
    ? mailDetail.subject
    : `Re: ${mailDetail.subject}`;
  const mailtoHref = replyTo.includes("@")
    ? `mailto:${encodeURIComponent(replyTo)}?subject=${encodeURIComponent(mailtoSubject)}`
    : null;

  async function handleSendReply(e: React.FormEvent) {
    e.preventDefault();
    if (!mailDetail || !replyConfirmed || !replyText.trim() || !replyTo.trim()) return;
    setSending(true);
    setReplyStatus("");
    setNeedsScope(false);
    try {
      const res = await fetch("/api/mail/reply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountEmail: targetAccount,
          to: replyTo.trim(),
          subject: mailDetail.subject,
          body: replyText.trim(),
          threadId: mailDetail.threadId || undefined,
          inReplyTo: mailDetail.rfc822MessageId || undefined,
          confirmed: true
        })
      });
      const data = (await res.json()) as { ok?: boolean; error?: string; needsSendScope?: boolean };
      if (res.ok && data.ok) {
        setReplyStatus("Reply sent successfully.");
        setReplyText("");
        setReplyConfirmed(false);
        setReplyOpen(false);
      } else {
        if (res.status === 403 && data.needsSendScope) {
          setNeedsScope(true);
        }
        setReplyStatus(data.error || "Could not send reply.");
      }
    } catch {
      setReplyStatus("Could not send reply right now.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="modal-backdrop mail-modal-backdrop" onClick={onClose}>
      <div
        className="mail-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={mailDetail.subject || "Email preview"}
      >
        <div className="mail-modal-head">
          <button type="button" className="mail-back-btn" aria-label="Back to MailMind" onClick={onClose}>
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

        {replyOpen && (
          <form ref={replyFormRef} className="reply-box" onSubmit={(e) => void handleSendReply(e)}>
            {!sendEnabled || needsScope ? (
              <div className="reply-scope-note">
                <span>
                  MailMind is currently <strong>read-only</strong> for <strong>{targetAccount || "this account"}</strong>.
                  Enable optional <code>gmail.send</code> permission to reply directly inside MailMind.
                </span>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <a
                    className="btn btn-primary btn-sm"
                    href={`/api/auth/google?mode=send&hint=${encodeURIComponent(targetAccount)}`}
                  >
                    Enable reply permission
                  </a>
                  {mailtoHref && (
                    <a className="btn btn-sm" href={mailtoHref}>
                      Reply in mail app
                    </a>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div className="field" style={{ marginBottom: 4 }}>
                  <label htmlFor="mail-reply-to">To</label>
                  <input
                    id="mail-reply-to"
                    type="email"
                    required
                    placeholder="recipient@example.com"
                    value={replyTo}
                    onChange={(e) => setReplyTo(e.target.value)}
                  />
                </div>
                <label htmlFor="mail-reply-body" style={{ fontSize: 12.5, fontWeight: 650, color: "var(--text-secondary)" }}>
                  Reply
                </label>
                <textarea
                  id="mail-reply-body"
                  rows={3}
                  required
                  placeholder={`Write your reply to ${replyTo || "sender"}…`}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                />
                <label className="pref-row" style={{ padding: "4px 0" }}>
                  <input
                    type="checkbox"
                    checked={replyConfirmed}
                    onChange={(e) => setReplyConfirmed(e.target.checked)}
                  />
                  <span>I confirm sending this reply from <strong>{targetAccount}</strong></span>
                </label>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
                  {mailtoHref && (
                    <a className="btn btn-sm" href={mailtoHref} style={{ marginRight: "auto" }}>
                      Open in mail app
                    </a>
                  )}
                  <button type="button" className="btn btn-sm" onClick={() => setReplyOpen(false)}>Cancel</button>
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={sending || !replyConfirmed || !replyText.trim() || !replyTo.trim()}
                  >
                    {sending ? "Sending…" : "Confirm & Send"}
                  </button>
                </div>
              </>
            )}
          </form>
        )}

        {replyStatus && <div className="notif-feedback" style={{ margin: "0 20px 8px" }} role="status">{replyStatus}</div>}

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
                disabled={mailDetail.loading}
                onClick={() => setReplyOpen((v) => !v)}
              >
                Reply
              </button>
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
            <a className="btn btn-primary" href={mailDetail.gmailExactUrl} target="_blank" rel="noopener noreferrer">
              Open in Gmail
            </a>
          )}
          <button type="button" className="btn push" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
