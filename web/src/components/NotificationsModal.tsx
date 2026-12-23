"use client";

import { useEffect, useState } from "react";
import type { NotificationPrefs } from "@/lib/notify_schedule";
import { DEFAULT_NOTIFICATION_PREFS } from "@/lib/notify_schedule";

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const buf = new ArrayBuffer(raw.length);
  const output = new Uint8Array(buf);
  for (let i = 0; i < raw.length; i++) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}

export async function getActivePushEndpoint(): Promise<string | null> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    return null;
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return null;
    const sub = await reg.pushManager.getSubscription();
    return sub?.endpoint ?? null;
  } catch {
    return null;
  }
}

export default function NotificationsModal({
  open,
  onClose
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [prefs, setPrefs] = useState<NotificationPrefs>(DEFAULT_NOTIFICATION_PREFS);
  const [vapidPublicKey, setVapidPublicKey] = useState<string | null>(null);
  const [webPushConfigured, setWebPushConfigured] = useState<boolean>(false);
  const [subCount, setSubCount] = useState<number>(0);
  const [permState, setPermState] = useState<string>("default");
  const [activeSub, setActiveSub] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<string>("");

  useEffect(() => {
    if (!open) return;
    setFeedback("");
    if (typeof window !== "undefined" && "Notification" in window) {
      setPermState(Notification.permission);
    } else {
      setPermState("unsupported");
    }
    void getActivePushEndpoint().then((ep) => setActiveSub(Boolean(ep)));
    void fetch("/api/push/prefs", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: {
        prefs?: NotificationPrefs;
        subscriptionCount?: number;
        webPushConfigured?: boolean;
        vapidPublicKey?: string | null;
      } | null) => {
        if (!d) return;
        if (d.prefs) setPrefs(d.prefs);
        setSubCount(d.subscriptionCount ?? 0);
        setWebPushConfigured(Boolean(d.webPushConfigured));
        setVapidPublicKey(d.vapidPublicKey ?? null);
      })
      .catch(() => undefined);
  }, [open]);

  if (!open) return null;

  async function enablePush() {
    if (typeof window === "undefined" || !("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
      setFeedback("Push notifications are not supported in this browser. On iPhone, add MailMind to the Home Screen first (iOS 16.4+).");
      return;
    }
    setBusy(true);
    setFeedback("");
    try {
      const permission = await Notification.requestPermission();
      setPermState(permission);
      if (permission !== "granted") {
        setFeedback("Permission was denied. Open your browser site settings and allow Notifications for MailMind.");
        return;
      }
      if (!webPushConfigured || !vapidPublicKey) {
        setFeedback("Browser popups enabled. Add VAPID keys on Vercel to receive alerts when this tab is closed.");
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      const sub = existing ?? await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey)
      });
      const json = sub.toJSON();
      const res = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpoint: sub.endpoint,
          keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" },
          deviceLabel: navigator.userAgent.slice(0, 60)
        })
      });
      if (res.ok) {
        setActiveSub(true);
        setSubCount((c) => Math.max(1, c));
        setFeedback("Push notifications enabled! Try Send test notification below.");
      } else {
        setFeedback("Could not register your device right now. Please try again.");
      }
    } catch {
      setFeedback("Could not enable push notifications right now.");
    } finally {
      setBusy(false);
    }
  }

  async function disablePush() {
    setBusy(true);
    setFeedback("");
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      const endpoint = sub?.endpoint ?? "";
      if (sub) await sub.unsubscribe().catch(() => false);
      await fetch("/api/push/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint })
      });
      setActiveSub(false);
      setSubCount((c) => Math.max(0, c - 1));
      setFeedback("Push notifications disabled for this device.");
    } finally {
      setBusy(false);
    }
  }

  async function sendTestPush() {
    setBusy(true);
    setFeedback("");
    try {
      const res = await fetch("/api/push/test", { method: "POST" });
      const data = (await res.json()) as { ok?: boolean; error?: string; sent?: number };
      if (res.ok && data.ok) {
        setFeedback("Test notification sent! Check your notification tray.");
      } else {
        setFeedback(data.error || "Could not send a test notification.");
      }
    } catch {
      setFeedback("Could not send a test notification.");
    } finally {
      setBusy(false);
    }
  }

  async function savePrefs() {
    setBusy(true);
    setFeedback("");
    try {
      const res = await fetch("/api/push/prefs", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(prefs)
      });
      if (res.ok) setFeedback("Notification settings saved.");
      else setFeedback("Could not save settings right now.");
    } finally {
      setBusy(false);
    }
  }

  const hours = Array.from({ length: 24 }, (_, i) => i);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-wide" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Notification settings">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h2>Notification settings</h2>
          <button type="button" className="icon-close" onClick={onClose}>&times;</button>
        </div>

        <div className="notif-status-box">
          <div>
            <strong>
              {permState === "denied"
                ? "Notifications blocked"
                : activeSub
                  ? "Push enabled on this device"
                  : permState === "granted"
                    ? "Browser permission granted"
                    : "Not enabled yet"}
            </strong>
            <p>
              {permState === "denied"
                ? "Open your browser or phone Settings → Site settings → Notifications → Allow MailMind."
                : !webPushConfigured
                  ? "Server VAPID keys are not set yet. Add NEXT_PUBLIC_VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY in Vercel for background tray alerts."
                  : `${subCount} active device${subCount === 1 ? "" : "s"} subscribed. Works even when this tab is closed.`}
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
            {!activeSub && permState !== "denied" && (
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void enablePush()}>
                Enable notifications
              </button>
            )}
            {activeSub && (
              <>
                <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void sendTestPush()}>
                  Send test notification
                </button>
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void disablePush()}>
                  Disable on this device
                </button>
              </>
            )}
          </div>
        </div>

        <div className="prefs-list">
          {([
            ["morningEnabled", "Morning 6:30 AM summary"],
            ["oneDayEnabled", "1 day before deadline"],
            ["twoHoursEnabled", "2 hours before deadline"],
            ["atDeadlineEnabled", "At the deadline"],
            ["followupEnabled", "Follow-up 15 min after deadline"],
            ["newMailEnabled", "New mail with a deadline or date change"],
            ["hideLockDetails", "Hide task details on lock screen"]
          ] as Array<[keyof NotificationPrefs, string]>).map(([key, label]) => (
            <label key={key} className="pref-row">
              <input
                type="checkbox"
                checked={Boolean(prefs[key])}
                onChange={(e) => setPrefs((p) => ({ ...p, [key]: e.target.checked }))}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>

        <div className="field-row" style={{ marginTop: 12 }}>
          <div className="field">
            <label>Quiet hours start</label>
            <select
              value={prefs.quietStartHour}
              onChange={(e) => setPrefs((p) => ({ ...p, quietStartHour: Number(e.target.value) }))}
            >
              {hours.map((h) => (
                <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Quiet hours end</label>
            <select
              value={prefs.quietEndHour}
              onChange={(e) => setPrefs((p) => ({ ...p, quietEndHour: Number(e.target.value) }))}
            >
              {hours.map((h) => (
                <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>
              ))}
            </select>
          </div>
        </div>

        {feedback && <p className="notif-feedback" role="status">{feedback}</p>}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void savePrefs()}>
            Save settings
          </button>
        </div>
      </div>
    </div>
  );
}
