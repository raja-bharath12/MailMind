"use client";

import { useState } from "react";
import type { SessionUser } from "@/lib/types";
import type { AccountInfo, SenderRuleItem } from "./types_ui";
import { colorIntToHex, emailInitial } from "./format";

export function ConsentGate({
  user,
  onSkip,
  onSignOut
}: {
  user: SessionUser;
  onSkip: () => void;
  onSignOut: () => void;
}) {
  const [checked, setChecked] = useState(false);

  return (
    <main className="consent-overlay">
      <section className="consent-card" aria-labelledby="gmail-consent-title">
        <h1 id="gmail-consent-title">Allow MailMind to access Gmail</h1>
        <p>
          Signed in as <strong>{user.email}</strong>. Connect your Gmail so MailMind can find
          your upcoming deadlines, assessments, interviews, bills, and bookings.
        </p>
        <ul className="consent-list">
          <li>Read-only access only — MailMind never sends, edits, or deletes email.</li>
          <li>Only extracted titles, sender names, due dates, and short deadline lines are saved.</li>
          <li>Full email bodies and OTP codes are never stored.</li>
          <li>Newsletters and ads are filtered out automatically.</li>
        </ul>
        <label className="consent-check">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          <span>
            I allow MailMind read-only access to my Gmail messages to detect deadlines and reminders.
          </span>
        </label>
        <div className="consent-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!checked}
            onClick={() => {
              window.location.href = `/api/auth/google?mode=gmail&hint=${encodeURIComponent(user.email)}`;
            }}
          >
            Continue &amp; Allow Gmail Access
          </button>
          <button type="button" className="btn" onClick={onSkip}>
            Skip for now
          </button>
        </div>
        <div className="consent-foot">
          <a href="/privacy">Privacy Policy</a> &middot; <a href="/terms">Terms of Service</a> &middot;{" "}
          <button type="button" className="inline-link-btn" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </section>
    </main>
  );
}

export function AddAccountConsentModal({
  open,
  onClose
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [checked, setChecked] = useState(false);
  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="consent-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <h1>Add another Google account</h1>
        <p>Each connected Gmail account stays separate — switch accounts anytime.</p>
        <label className="consent-check">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          <span>
            I allow MailMind read-only access to the selected Gmail account to detect deadlines and reminders.
          </span>
        </label>
        <div className="consent-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!checked}
            onClick={() => {
              window.location.href = "/api/auth/google?mode=link";
            }}
          >
            Continue &amp; Choose Google Account
          </button>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

export function SenderRulesModal({
  open,
  rules,
  onClose,
  onDeleteRule,
  onPromoteMute
}: {
  open: boolean;
  rules: SenderRuleItem[];
  onClose: () => void;
  onDeleteRule: (id: number) => void;
  onPromoteMute: (senderKey: string) => void;
}) {
  if (!open) return null;
  const visible = rules.filter((r) => r.rule === "MUTE" || r.rule === "IMPORTANT" || r.rejectCount > 0);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h2>Sender rules</h2>
          <button type="button" className="icon-close" onClick={onClose}>&times;</button>
        </div>
        <p style={{ fontSize: 13, color: "var(--text-secondary)", marginBottom: 12 }}>
          Open any task or email to <strong>Mute sender</strong> or mark <strong>Always important</strong>.
          Tapping &ldquo;Not important&rdquo; twice suggests muting automatically.
        </p>
        {visible.length === 0 ? (
          <div style={{ fontSize: 13, color: "var(--text-muted)", padding: "14px 0", textAlign: "center" }}>
            No custom sender rules yet.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: "50vh", overflowY: "auto" }}>
            {visible.map((rule) => (
              <div key={rule.id} className="rule-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 650, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {rule.senderKey}
                  </div>
                  <span className={`tag ${rule.rule === "MUTE" ? "src" : rule.rule === "IMPORTANT" ? "HIGH" : "MEDIUM"}`}>
                    {rule.rule === "MUTE"
                      ? "Muted"
                      : rule.rule === "IMPORTANT"
                        ? "Always important"
                        : `Dismissed ${rule.rejectCount}×`}
                  </span>
                </div>
                {rule.rule === "REJECT_TRACK" && rule.rejectCount >= 2 && (
                  <button type="button" className="btn btn-sm" onClick={() => onPromoteMute(rule.senderKey)}>
                    Mute
                  </button>
                )}
                <button type="button" className="btn btn-sm" onClick={() => onDeleteRule(rule.id)}>
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 14 }}>
          <button type="button" className="btn btn-primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}

export function MoreSheet({
  open,
  accounts,
  activeAccountEmail,
  unreadCount,
  doneCount,
  billsCount,
  dark,
  syncing,
  onClose,
  onSwitchAccount,
  onAddAccount,
  onNavigate,
  onOpenChart,
  onOpenRules,
  onSync,
  onToggleDark,
  onEnableAlerts,
  onSignOut,
  onDeleteAccount
}: {
  open: boolean;
  accounts: AccountInfo[];
  activeAccountEmail: string;
  unreadCount: number;
  doneCount: number;
  billsCount: number;
  dark: boolean;
  syncing: boolean;
  onClose: () => void;
  onSwitchAccount: (acct: AccountInfo) => void;
  onAddAccount: () => void;
  onNavigate: (tab: "bills" | "insights" | "done" | "mail" | "notifications") => void;
  onOpenChart: () => void;
  onOpenRules: () => void;
  onSync: () => void;
  onToggleDark: () => void;
  onEnableAlerts: () => void;
  onSignOut: () => void;
  onDeleteAccount: () => void;
}) {
  if (!open) return null;

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="More options">
        <div className="detail-handle" aria-hidden="true" />
        <div className="sheet-head">
          <strong>More</strong>
          <button type="button" className="icon-close" onClick={onClose}>&times;</button>
        </div>

        <div className="sheet-grid">
          <button type="button" className="btn" onClick={() => { onClose(); onNavigate("bills"); }}>
            Bills ({billsCount})
          </button>
          <button type="button" className="btn" onClick={() => { onClose(); onNavigate("insights"); }}>
            Insights
          </button>
          <button type="button" className="btn" onClick={() => { onClose(); onNavigate("notifications"); }}>
            Alerts {unreadCount > 0 ? `(${unreadCount})` : ""}
          </button>
          <button type="button" className="btn" onClick={() => { onClose(); onNavigate("done"); }}>
            Completed ({doneCount})
          </button>
          <button type="button" className="btn" onClick={() => { onClose(); onNavigate("mail"); }}>
            All mail
          </button>
          <button type="button" className="btn" onClick={() => { onClose(); onOpenChart(); }}>
            Work Done chart
          </button>
          <button type="button" className="btn" onClick={() => { onClose(); onOpenRules(); }}>
            Sender rules
          </button>
          <button type="button" className="btn" disabled={syncing} onClick={() => { onClose(); onSync(); }}>
            {syncing ? "Syncing…" : "Sync Gmail"}
          </button>
          <button type="button" className="btn" onClick={() => { onClose(); onToggleDark(); }}>
            {dark ? "Light mode" : "Dark mode"}
          </button>
          <button type="button" className="btn" onClick={() => { onClose(); onEnableAlerts(); }}>
            Notifications
          </button>
          <button type="button" className="btn" onClick={() => { onClose(); onSignOut(); }}>
            Sign out
          </button>
        </div>

        {accounts.length > 0 && (
          <div className="acct-list" style={{ marginTop: 14, borderTop: "1px solid var(--border)", paddingTop: 10 }}>
            <div className="acct-section-label">Accounts</div>
            {accounts.map((acct) => {
              const isCurrent = acct.email.toLowerCase() === activeAccountEmail.toLowerCase();
              return (
                <button
                  key={acct.id}
                  type="button"
                  className={`acct-row ${isCurrent ? "active" : ""}`}
                  style={{ width: "100%" }}
                  onClick={() => { onClose(); onSwitchAccount(acct); }}
                >
                  <span className="acct-dot" style={{ background: colorIntToHex(acct.color) }}>
                    {emailInitial(acct.display_name, acct.email)}
                  </span>
                  <div className="acct-info">
                    <strong>{acct.display_name || acct.email}</strong>
                    <span>{acct.email}</span>
                  </div>
                  {isCurrent && <span className="acct-pill">Active</span>}
                </button>
              );
            })}
            <button
              type="button"
              className="acct-add-link"
              style={{ border: "none", background: "transparent", width: "100%", textAlign: "left", cursor: "pointer" }}
              onClick={() => { onClose(); onAddAccount(); }}
            >
              + Add another Google account
            </button>
          </div>
        )}

        <button
          type="button"
          className="btn btn-danger-ghost"
          style={{ width: "100%", marginTop: 10 }}
          onClick={() => { onClose(); onDeleteAccount(); }}
        >
          Delete account &amp; data
        </button>
      </div>
    </div>
  );
}
