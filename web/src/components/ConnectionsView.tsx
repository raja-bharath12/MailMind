"use client";

import type { AccountInfo, SenderRuleItem } from "./types_ui";
import { colorIntToHex, emailInitial } from "./format";

export default function ConnectionsView({
  accounts,
  activeAccountEmail,
  senderRules,
  syncing,
  dark,
  aiConfigured,
  canInstallApp,
  isStandalone,
  updateAvailable,
  checkingUpdate,
  appVersionLabel,
  updateStatusText,
  androidDownloadUrl,
  androidVersionName,
  onInstallApp,
  onCheckForUpdates,
  onApplyUpdate,
  onSwitchAccount,
  onUnlinkAccount,
  onAddAccount,
  onSync,
  onRepairSync,
  onCleanupNoise,
  onOpenNotifications,
  onOpenRules,
  onToggleDark,
  onSignOut,
  onDeleteAccount
}: {
  accounts: AccountInfo[];
  activeAccountEmail: string;
  senderRules: SenderRuleItem[];
  syncing: boolean;
  dark: boolean;
  aiConfigured: boolean;
  canInstallApp: boolean;
  isStandalone: boolean;
  updateAvailable: boolean;
  checkingUpdate: boolean;
  appVersionLabel: string;
  updateStatusText: string;
  androidDownloadUrl: string;
  androidVersionName: string;
  onInstallApp: () => void;
  onCheckForUpdates: () => void;
  onApplyUpdate: () => void;
  onSwitchAccount: (acct: AccountInfo) => void;
  onUnlinkAccount: (acct: AccountInfo) => void;
  onAddAccount: () => void;
  onSync: () => void;
  onRepairSync: () => void;
  onCleanupNoise: () => void;
  onOpenNotifications: () => void;
  onOpenRules: () => void;
  onToggleDark: () => void;
  onSignOut: () => void;
  onDeleteAccount: () => void;
}) {
  return (
    <section className="connections-grid" aria-label="Connections and settings">
      {!isStandalone && (
        <div className="v2-card conn-card-wide">
          <div className="v2-card-head">
            <h3>Install &amp; update</h3>
          </div>
          <p className="v2-empty-sm" style={{ marginBottom: 12 }}>
            Install MailMind on your Home Screen for quick access, or check for the latest browser version.
          </p>
          <div className="conn-toolbar" style={{ marginTop: 0 }}>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              style={{ minHeight: 44 }}
              onClick={onInstallApp}
            >
              {canInstallApp ? "Install app" : "Install app"}
            </button>
            {updateAvailable ? (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                style={{ minHeight: 44 }}
                onClick={onApplyUpdate}
              >
                Update now
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-sm"
                style={{ minHeight: 44 }}
                disabled={checkingUpdate}
                onClick={onCheckForUpdates}
              >
                {checkingUpdate ? "Checking…" : "Check for updates"}
              </button>
            )}
            {androidDownloadUrl && (
              <a
                className="btn btn-sm"
                style={{ minHeight: 44 }}
                href={androidDownloadUrl}
                download={`MailMind-${androidVersionName || "latest"}.apk`}
                rel="noopener noreferrer"
              >
                Download APK{androidVersionName ? ` (${androidVersionName})` : ""}
              </a>
            )}
          </div>
          {updateStatusText && (
            <p className="notif-feedback" role="status" style={{ marginTop: 10 }}>
              {updateStatusText}
            </p>
          )}
        </div>
      )}

      <div className="v2-card">
        <div className="v2-card-head">
          <h3>Gmail accounts</h3>
          <button type="button" className="btn btn-sm btn-primary" onClick={onAddAccount}>
            + Add account
          </button>
        </div>
        <p className="v2-empty-sm" style={{ marginBottom: 12 }}>
          Read-only by default (<code>gmail.readonly</code>). Reply permission (<code>gmail.send</code>) is strictly optional per account.
        </p>

        {accounts.length === 0 ? (
          <p className="v2-empty-sm">No Gmail account connected yet.</p>
        ) : (
          <div className="conn-list">
            {accounts.map((acct) => {
              const isCurrent = acct.email.toLowerCase() === activeAccountEmail.toLowerCase();
              return (
                <div key={acct.id} className={`conn-row ${isCurrent ? "active" : ""}`}>
                  <span className="acct-dot" style={{ background: colorIntToHex(acct.color) }}>
                    {emailInitial(acct.display_name, acct.email)}
                  </span>
                  <div className="acct-info">
                    <strong>{acct.display_name || acct.email}</strong>
                    <span>{acct.email}{acct.is_primary ? " · Primary" : ""}{acct.send_enabled ? " · Reply enabled" : " · Read-only"}</span>
                  </div>
                  <div className="conn-actions">
                    {!isCurrent && (
                      <button type="button" className="btn btn-sm" onClick={() => onSwitchAccount(acct)}>
                        View
                      </button>
                    )}
                    {acct.needs_reconnect ? (
                      <a className="btn btn-sm btn-primary" href={`/api/auth/google?mode=gmail&hint=${encodeURIComponent(acct.email)}`}>
                        Reconnect
                      </a>
                    ) : !acct.send_enabled ? (
                      <a
                        className="btn btn-sm"
                        href={`/api/auth/google?mode=send&hint=${encodeURIComponent(acct.email)}`}
                        title="Optional: allow MailMind to send confirmed replies"
                      >
                        Enable reply
                      </a>
                    ) : null}
                    {!acct.is_primary && (
                      <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => onUnlinkAccount(acct)}>
                        Remove
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="conn-toolbar">
          <button type="button" className="btn btn-sm" disabled={syncing} onClick={onSync}>
            {syncing ? "Syncing…" : "Sync now"}
          </button>
          <button type="button" className="btn btn-sm" disabled={syncing} onClick={onRepairSync}>
            Repair times &amp; re-scan
          </button>
          <button type="button" className="btn btn-sm" onClick={onCleanupNoise}>
            Clean up noise
          </button>
        </div>
      </div>

      <div className="v2-card">
        <div className="v2-card-head">
          <h3>Phone number &amp; SMS</h3>
          <span className="tag src">Android on-device</span>
        </div>
        <p className="v2-empty-sm" style={{ marginBottom: 10 }}>
          The website Android APK focuses on Gmail sync, Share-to-MailMind, Reply, alarms, and reminders without
          <code> READ_SMS</code>, <code>RECEIVE_SMS</code>, or Notification Access so Google Play Protect allows direct browser installs cleanly.
        </p>
        <ul className="conn-steps">
          <li>Tap <strong>Download APK</strong> above to install MailMind Android <strong>v2.3.2</strong>.</li>
          <li>To track a text message or WhatsApp deadline safely, tap <strong>Share &rarr; MailMind</strong> from that app.</li>
          <li>For on-device SIM SMS scanning, use the optional <code>full</code> USB/ADB developer build.</li>
        </ul>
        <p className="v2-empty-sm" style={{ marginTop: 10 }}>
          Web browsers and iPhones cannot read SMS directly — even with phone-number login.
          Phone-number OTP sign-in (replacing/joining Google Sign-In) requires configuring Firebase Phone Auth or Twilio Verify.
        </p>
      </div>

      <div className="v2-card">
        <div className="v2-card-head">
          <h3>Alerts, filtering &amp; AI</h3>
        </div>
        <div className="conn-actions-col">
          <button type="button" className="conn-setting-btn" onClick={onOpenNotifications}>
            <div>
              <strong>Push notifications &amp; quiet hours</strong>
              <span>Morning 6:30 AM summary, −1 day, −2 hours, follow-up, lock-screen privacy</span>
            </div>
            <span>Configure &rarr;</span>
          </button>
          <button type="button" className="conn-setting-btn" onClick={onOpenRules}>
            <div>
              <strong>Sender rules</strong>
              <span>{senderRules.length} saved mute / always-important rules</span>
            </div>
            <span>Manage &rarr;</span>
          </button>
          <div className="conn-setting-btn static">
            <div>
              <strong>Optional AI triage</strong>
              <span>
                {aiConfigured
                  ? "Enabled on server (OTP/phone-redacted snippets only, consent-gated)"
                  : "Rule-based mode active (no email text sent to any AI model)"}
              </span>
            </div>
            <span className="tag src">{aiConfigured ? "AI + Rules" : "Rules"}</span>
          </div>
        </div>
      </div>

      <div className="v2-card">
        <div className="v2-card-head">
          <h3>Preferences &amp; account</h3>
        </div>
        <div className="conn-toolbar" style={{ marginTop: 0 }}>
          <button type="button" className="btn btn-sm" onClick={onToggleDark}>
            {dark ? "Switch to Light mode" : "Switch to Dark mode"}
          </button>
          <button type="button" className="btn btn-sm" onClick={onSignOut}>
            Sign out
          </button>
          <button type="button" className="btn btn-sm btn-danger-ghost" onClick={onDeleteAccount}>
            Delete account &amp; data
          </button>
        </div>
        <div className="conn-version-line">
          Version: <strong>{appVersionLabel || "v1.0.0"}</strong>
        </div>
      </div>
    </section>
  );
}
