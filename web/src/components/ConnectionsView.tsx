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
      <div className="v2-card conn-card-wide">
        <div className="v2-card-head">
          <h3>Install app &amp; updates</h3>
          {appVersionLabel && <span className="tag src">{appVersionLabel}</span>}
        </div>
        <p className="v2-empty-sm" style={{ marginBottom: 12 }}>
          {isStandalone
            ? "MailMind is installed on this device. Check below anytime for the latest version."
            : "Install MailMind on your phone Home Screen for faster access and background notifications."}
        </p>
        <div className="conn-toolbar" style={{ marginTop: 0 }}>
          {isStandalone ? (
            <button type="button" className="btn btn-sm" disabled>
              App installed
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              style={{ minHeight: 44 }}
              onClick={onInstallApp}
            >
              {canInstallApp ? "Install MailMind app" : "Install app"}
            </button>
          )}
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
              target="_blank"
              rel="noopener noreferrer"
            >
              Download Android APK{androidVersionName ? ` (${androidVersionName})` : ""}
            </a>
          )}
        </div>
        {updateStatusText && (
          <p className="notif-feedback" role="status" style={{ marginTop: 10 }}>
            {updateStatusText}
          </p>
        )}
      </div>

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
          No phone-number OTP login is needed to sync SMS on Android. Your phone reads your SIM inbox locally
          (<code>READ_SMS</code> &amp; <code>RECEIVE_SMS</code>) even when the app is closed — OTPs and full messages
          never leave your phone or touch this database.
        </p>
        <ul className="conn-steps">
          <li>Install MailMind Android <strong>v2.2.0</strong> and sign in with Google.</li>
          <li>Open <strong>Avatar &rarr; Sources &amp; connections</strong> inside the app.</li>
          <li>Tap <strong>Scan SMS inbox (last 30 days)</strong> and allow SMS permission for instant + 15-minute background sync.</li>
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
      </div>
    </section>
  );
}
