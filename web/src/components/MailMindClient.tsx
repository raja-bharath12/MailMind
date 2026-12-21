"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { NotificationDTO, Priority, ReminderDTO, SessionUser, TaskCategory } from "@/lib/types";

type ReminderBucket = "today" | "week" | "later" | "overdue" | "done";
type TabKey = ReminderBucket | "notifications" | "mail";

interface MailMessageItem {
  externalId: string;
  accountEmail: string;
  sender: string;
  subject: string;
  snippet: string;
  receivedAtMillis: number;
  labels: string[];
  reminderId: number | null;
}

interface MailAccountOption {
  id: number;
  email: string;
  displayName: string;
}

const DISPLAY_LABELS = new Set([
  "INBOX", "IMPORTANT", "STARRED", "SENT", "UNREAD",
  "CATEGORY_PERSONAL", "CATEGORY_UPDATES", "CATEGORY_PROMOTIONS",
  "CATEGORY_SOCIAL", "CATEGORY_FORUMS", "TRASH", "SPAM"
]);

function formatGmailLabel(label: string): string {
  return label.replace("CATEGORY_", "").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

interface AccountInfo {
  id: number;
  email: string;
  display_name: string;
  enabled: boolean;
  needs_reconnect: boolean;
  last_sync_millis: string | number;
}

interface WorkDoneResponse {
  range: "day" | "month" | "year";
  value: string;
  total: number;
  completed: number;
  pending: number;
  overdue: number;
  pct: number;
  buckets: Array<{ label: string; completed: number; pending: number; overdue: number }>;
  tasks: Array<{ id: number; title: string; taskCategory: string; status: string; deadlineMillis: number }>;
}

const CAT_LABELS: Record<string, string> = {
  ASSESSMENT: "Assessment",
  INTERVIEW: "Interview",
  PAYMENT: "Payment",
  MEETING: "Meeting",
  IMPORTANT_WORK: "Important Work"
};

const GMAIL_API_LIBRARY_URL =
  "https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=mailmind-518404";

const SYNC_ERROR_COPY: Record<string, string> = {
  gmail_api_disabled:
    "Gmail API is not enabled in Google Cloud yet. Click Enable Gmail API, turn it on, wait 30 seconds, then tap Retry.",
  gmail_scope_missing:
    "Read-only Gmail permission was not granted. Click Reconnect, tap Continue on Google's screen, and check the Gmail access box.",
  gmail_api_forbidden:
    "Gmail API access was denied. Enable the Gmail API in Google Cloud or click Reconnect and allow read-only Gmail access.",
  missing_refresh_token: "Reconnect your Google account so MailMind can read your recent emails.",
  token_refresh_failed: "Your Google session expired. Please reconnect your account.",
  token_expired: "Your Google access expired. Please reconnect your account.",
  rate_limited: "Gmail rate limit reached. Please wait a moment and try syncing again.",
  no_connected_account: "No Google account is connected yet. Please sign in again.",
  sync_failed: "Could not sync Gmail right now. Please try again."
};

function getGmailUrl(sourceType: string, sourceId: string, externalId: string): string | null {
  if (sourceType !== "EMAIL") return null;
  const cleanId = externalId.trim();
  if (!/^[a-zA-Z0-9_-]{6,64}$/.test(cleanId)) return null;
  const email = sourceId.trim();
  const authParam = email && email.includes("@") ? `?authuser=${encodeURIComponent(email)}` : "";
  return `https://mail.google.com/mail/${authParam}#all/${encodeURIComponent(cleanId)}`;
}

function toYmd(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function fmtDT(ms: number): string {
  return new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function bucketOf(r: ReminderDTO, now: number): ReminderBucket {
  if (r.status === "DONE") return "done";
  if (r.deadlineMillis < now) return "overdue";
  const endToday = new Date(now);
  endToday.setHours(23, 59, 59, 999);
  if (r.deadlineMillis <= endToday.getTime()) return "today";
  if (r.deadlineMillis <= now + 7 * 86400000) return "week";
  return "later";
}

export default function MailMindClient({ user }: { user: SessionUser }) {
  const [tab, setTab] = useState<TabKey>("today");
  const [reminders, setReminders] = useState<ReminderDTO[]>([]);
  const [notifications, setNotifications] = useState<NotificationDTO[]>([]);
  const [toasts, setToasts] = useState<NotificationDTO[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncErrorCode, setSyncErrorCode] = useState<string | null>(null);
  const [needsReconnect, setNeedsReconnect] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState(0);
  const [highlightedId, setHighlightedId] = useState<number | null>(null);
  const [pendingFocusId, setPendingFocusId] = useState<number | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [chartRange, setChartRange] = useState<"day" | "month" | "year">("day");
  const [chartValue, setChartValue] = useState(toYmd(Date.now()));
  const [workDone, setWorkDone] = useState<WorkDoneResponse | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [dark, setDark] = useState(false);
  const autoSyncedRef = useRef(false);
  const stopSyncRef = useRef(false);

  // Live All Mail state (never persists full email bodies in DB)
  const [mailItems, setMailItems] = useState<MailMessageItem[]>([]);
  const [mailAccounts, setMailAccounts] = useState<MailAccountOption[]>([]);
  const [mailAccountId, setMailAccountId] = useState<number>(0);
  const [mailQuery, setMailQuery] = useState("");
  const [mailIncludeAll, setMailIncludeAll] = useState(false);
  const [mailNextToken, setMailNextToken] = useState<string | null>(null);
  const [mailEstimate, setMailEstimate] = useState(0);
  const [mailLoading, setMailLoading] = useState(false);
  const [mailError, setMailError] = useState<string | null>(null);
  const [mailLoadedOnce, setMailLoadedOnce] = useState(false);
  const [syncResume, setSyncResume] = useState<{ accountIndex: number; pageToken: string | null } | null>(null);

  // Add reminder form state
  const [title, setTitle] = useState("");
  const [sender, setSender] = useState("");
  const [category, setCategory] = useState<TaskCategory | "AUTO">("AUTO");
  const [priority, setPriority] = useState<Priority>("MEDIUM");
  const [when, setWhen] = useState(() => {
    const d = new Date(Date.now() + 3600000);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  });
  const [note, setNote] = useState("");

  const loadAll = useCallback(async () => {
    const [rRes, nRes] = await Promise.all([
      fetch("/api/reminders", { cache: "no-store" }),
      fetch("/api/notifications", { cache: "no-store" })
    ]);
    if (rRes.ok) {
      const data = (await rRes.json()) as { reminders: ReminderDTO[] };
      setReminders(data.reminders);
    }
    if (nRes.ok) {
      const data = (await nRes.json()) as { notifications: NotificationDTO[] };
      setNotifications(data.notifications);
    }
  }, []);

  const loadWorkDone = useCallback(async (range: "day" | "month" | "year", value: string) => {
    const res = await fetch(`/api/work-done?range=${range}&value=${encodeURIComponent(value)}`, { cache: "no-store" });
    if (res.ok) {
      setWorkDone((await res.json()) as WorkDoneResponse);
    }
  }, []);

  const checkAlerts = useCallback(async () => {
    const res = await fetch("/api/alerts/check", { method: "POST" });
    if (!res.ok) return;
    const data = (await res.json()) as { triggered: NotificationDTO[] };
    if (data.triggered.length > 0) {
      setToasts((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        const fresh = data.triggered.filter((x) => !seen.has(x.id));
        return [...fresh, ...prev].slice(0, 20);
      });
      setNotifications((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        const fresh = data.triggered.filter((x) => !seen.has(x.id));
        return [...fresh, ...prev];
      });
      if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
        for (const n of data.triggered) {
          const titleText = `MailMind · ${n.title}`;
          const opts = {
            body: n.message,
            tag: `mailmind-${n.id}`,
            data: { reminderId: n.reminderId }
          };
          if ("serviceWorker" in navigator) {
            navigator.serviceWorker.ready
              .then((reg) => reg.showNotification(titleText, opts))
              .catch(() => {
                const fallback = new Notification(titleText, { body: n.message });
                fallback.onclick = () => {
                  window.focus();
                  if (n.reminderId) setPendingFocusId(n.reminderId);
                  fallback.close();
                };
              });
          } else {
            const notif = new Notification(titleText, { body: n.message });
            notif.onclick = () => {
              window.focus();
              if (n.reminderId) setPendingFocusId(n.reminderId);
              notif.close();
            };
          }
        }
      }
    }
  }, []);

  const loadMail = useCallback(
    async (opts: { reset?: boolean; pageToken?: string | null; q?: string; includeAll?: boolean; accountId?: number } = {}) => {
      const reset = opts.reset ?? false;
      const q = opts.q !== undefined ? opts.q : mailQuery;
      const includeAll = opts.includeAll !== undefined ? opts.includeAll : mailIncludeAll;
      const acctId = opts.accountId !== undefined ? opts.accountId : mailAccountId;
      const params = new URLSearchParams();
      if (q.trim()) params.set("q", q.trim());
      if (includeAll) params.set("includeAll", "1");
      if (acctId > 0) params.set("accountId", String(acctId));
      if (!reset && opts.pageToken) params.set("pageToken", opts.pageToken);

      setMailLoading(true);
      setMailError(null);
      try {
        const res = await fetch(`/api/mail?${params.toString()}`, { cache: "no-store" });
        const d = (await res.json()) as {
          ok?: boolean;
          errorCode?: string | null;
          messages?: MailMessageItem[];
          accounts?: MailAccountOption[];
          selectedAccountId?: number;
          nextPageToken?: string | null;
          resultSizeEstimate?: number;
        };
        if (d.accounts) setMailAccounts(d.accounts);
        if (d.selectedAccountId && mailAccountId === 0) setMailAccountId(d.selectedAccountId);
        if (res.ok && d.ok !== false) {
          const incoming = d.messages ?? [];
          setMailItems((prev) => {
            if (reset) return incoming;
            const seen = new Set(prev.map((m) => `${m.accountEmail}:${m.externalId}`));
            return [...prev, ...incoming.filter((m) => !seen.has(`${m.accountEmail}:${m.externalId}`))];
          });
          setMailNextToken(d.nextPageToken ?? null);
          setMailEstimate(d.resultSizeEstimate ?? incoming.length);
          setMailLoadedOnce(true);
        } else {
          const code = d.errorCode ?? "sync_failed";
          setMailError(SYNC_ERROR_COPY[code] ?? SYNC_ERROR_COPY.sync_failed);
        }
      } catch {
        setMailError(SYNC_ERROR_COPY.sync_failed);
      } finally {
        setMailLoading(false);
      }
    },
    [mailQuery, mailIncludeAll, mailAccountId]
  );

  const syncGmail = useCallback(async (resume?: { accountIndex: number; pageToken: string | null }) => {
    stopSyncRef.current = false;
    setSyncing(true);
    setSyncError(null);
    setSyncErrorCode(null);
    setSyncResume(null);
    let totalScanned = 0;
    let totalMatched = 0;
    let totalAdded = 0;
    let accountIndex = resume?.accountIndex ?? 0;
    let pageToken: string | null = resume?.pageToken ?? null;
    let hasMore = true;
    let batches = 0;
    const MAX_BATCHES = 40;

    setStatusMsg("Scanning all emails in Gmail for deadlines…");
    try {
      while (hasMore && batches < MAX_BATCHES && !stopSyncRef.current) {
        batches++;
        const res = await fetch("/api/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accountIndex, pageToken, pageSize: 50 })
        });
        const d = (await res.json()) as {
          ok?: boolean;
          scanned?: number;
          matched?: number;
          added?: number;
          hasMore?: boolean;
          nextPageToken?: string | null;
          nextAccountIndex?: number;
          errorCode?: string | null;
        };

        if (!res.ok || d.ok === false) {
          const code = d.errorCode ?? "sync_failed";
          setSyncErrorCode(code);
          setSyncError(SYNC_ERROR_COPY[code] ?? SYNC_ERROR_COPY.sync_failed);
          if (
            code === "missing_refresh_token" ||
            code === "token_refresh_failed" ||
            code === "token_expired" ||
            code === "gmail_scope_missing"
          ) {
            setNeedsReconnect(true);
          }
          setStatusMsg("");
          return;
        }

        totalScanned += d.scanned ?? 0;
        totalMatched += d.matched ?? 0;
        totalAdded += d.added ?? 0;
        hasMore = Boolean(d.hasMore);
        pageToken = d.nextPageToken ?? null;
        accountIndex = d.nextAccountIndex ?? accountIndex + 1;
        setNeedsReconnect(false);
        setLastSyncedAt(Date.now());
        setStatusMsg(
          hasMore
            ? `Scanning Gmail… ${totalScanned} emails checked · ${totalAdded} new deadline${totalAdded === 1 ? "" : "s"} found`
            : totalAdded > 0
              ? `Scanned ${totalScanned} emails across Gmail · added ${totalAdded} new deadline${totalAdded === 1 ? "" : "s"}`
              : totalMatched > 0
                ? `Scanned ${totalScanned} emails across Gmail · ${totalMatched} deadline${totalMatched === 1 ? "" : "s"} up to date`
                : `Scanned ${totalScanned} emails across Gmail · no deadline dates found`
        );
        if ((d.added ?? 0) > 0 || batches === 1) {
          await loadAll();
        }
      }

      if (hasMore) {
        setSyncResume({ accountIndex, pageToken });
        setStatusMsg(
          `Paused after ${totalScanned} emails (${totalAdded} new). Click Continue sync to scan the rest of Gmail.`
        );
      } else {
        setSyncResume(null);
      }
      await loadAll();
      await checkAlerts();
    } catch {
      setSyncErrorCode("sync_failed");
      setSyncError(SYNC_ERROR_COPY.sync_failed);
      setStatusMsg("");
    } finally {
      setSyncing(false);
    }
  }, [loadAll, checkAlerts]);

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
    const urlParams = new URLSearchParams(window.location.search);
    const paramId = Number(urlParams.get("reminderId") ?? "0");
    if (Number.isInteger(paramId) && paramId > 0) {
      setPendingFocusId(paramId);
      urlParams.delete("reminderId");
      const next = urlParams.toString();
      window.history.replaceState({}, "", next ? `${window.location.pathname}?${next}` : window.location.pathname);
    }

    const onSwMessage = (event: MessageEvent) => {
      const msg = event.data as { type?: string; reminderId?: number | null } | null;
      if (msg?.type === "OPEN_REMINDER" && msg.reminderId && msg.reminderId > 0) {
        setPendingFocusId(msg.reminderId);
      }
    };
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("message", onSwMessage);
    }

    void loadAll();
    void checkAlerts();

    // Auto-sync once on first sign-in (or when account has never synced yet).
    if (!autoSyncedRef.current) {
      autoSyncedRef.current = true;
      void (async () => {
        try {
          const meRes = await fetch("/api/auth/me", { cache: "no-store" });
          if (!meRes.ok) return;
          const meData = (await meRes.json()) as { accounts?: AccountInfo[] };
          const accounts = meData.accounts ?? [];
          if (accounts.some((a) => a.needs_reconnect)) {
            setNeedsReconnect(true);
          }
          const latestSync = accounts.reduce((max, a) => Math.max(max, Number(a.last_sync_millis || 0)), 0);
          setLastSyncedAt(latestSync);
          if (accounts.length > 0 && latestSync === 0) {
            await syncGmail();
          }
        } catch {
          // Ignore transient status fetch failure.
        }
      })();
    }

    const timer = setInterval(() => void checkAlerts(), 30000);
    return () => {
      clearInterval(timer);
      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener("message", onSwMessage);
      }
    };
  }, [loadAll, checkAlerts, syncGmail]);

  useEffect(() => {
    if (!pendingFocusId || reminders.length === 0) return;
    const match = reminders.find((r) => r.id === pendingFocusId);
    if (!match) return;
    setTab(bucketOf(match, Date.now()));
    setHighlightedId(match.id);
    setPendingFocusId(null);
    setTimeout(() => {
      document.getElementById(`reminder-${match.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
    const clearTimer = setTimeout(() => setHighlightedId((cur) => (cur === match.id ? null : cur)), 6000);
    return () => clearTimeout(clearTimer);
  }, [pendingFocusId, reminders]);

  useEffect(() => {
    if (drawerOpen) {
      void loadWorkDone(chartRange, chartValue);
    }
  }, [drawerOpen, chartRange, chartValue, loadWorkDone]);

  useEffect(() => {
    if (tab === "mail" && !mailLoadedOnce && !mailLoading) {
      void loadMail({ reset: true });
    }
  }, [tab, mailLoadedOnce, mailLoading, loadMail]);

  useEffect(() => {
    if (dark) document.documentElement.setAttribute("data-theme", "dark");
    else document.documentElement.removeAttribute("data-theme");
  }, [dark]);

  async function patchReminder(id: number, action: "done" | "snooze_1h" | "reopen") {
    await fetch(`/api/reminders/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action })
    });
    setToasts((prev) => prev.filter((t) => t.reminderId !== id));
    await loadAll();
    if (drawerOpen) await loadWorkDone(chartRange, chartValue);
  }

  async function removeReminder(id: number) {
    await fetch(`/api/reminders/${id}`, { method: "DELETE" });
    setToasts((prev) => prev.filter((t) => t.reminderId !== id));
    await loadAll();
    if (drawerOpen) await loadWorkDone(chartRange, chartValue);
  }

  async function markAllRead() {
    await fetch("/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "mark_all_read" })
    });
    await loadAll();
  }

  async function saveReminder(e: React.FormEvent) {
    e.preventDefault();
    const deadlineMillis = new Date(when).getTime();
    if (!title.trim() || !Number.isFinite(deadlineMillis)) return;
    await fetch("/api/reminders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: title.trim(),
        sender: sender.trim(),
        taskCategory: category,
        priority,
        sourceType: "MANUAL",
        sourceSentence: note.trim(),
        deadlineMillis,
        morningReminderEnabled: true,
        followupCheckEnabled: true
      })
    });
    setAddOpen(false);
    setTitle("");
    setSender("");
    setNote("");
    await loadAll();
  }

  async function signOut() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/";
  }

  async function deleteAccount() {
    const confirmed = window.confirm(
      "Disconnect Google, revoke MailMind's access, and permanently delete all your saved reminders and notifications?"
    );
    if (!confirmed) return;
    const res = await fetch("/api/account", { method: "DELETE" });
    if (res.ok) {
      window.location.href = "/";
    } else {
      setSyncError("Could not delete account data right now. Please try again.");
    }
  }

  const now = Date.now();
  const counts = { today: 0, week: 0, later: 0, overdue: 0, done: 0 };
  reminders.forEach((r) => { counts[bucketOf(r, now)]++; });
  const unreadCount = notifications.filter((n) => !n.isRead).length;
  const tabTitle: Record<TabKey, string> = {
    today: "Today",
    week: "This week",
    later: "Later",
    overdue: "Overdue",
    notifications: "Notifications",
    done: "Completed",
    mail: "All Mail"
  };

  const visibleReminders = reminders.filter((r) => bucketOf(r, now) === tab);
  const reminderById = new Map(reminders.map((r) => [r.id, r]));
  const firstNonEmptyBucket: ReminderBucket | null =
    counts.today > 0
      ? "today"
      : counts.week > 0
        ? "week"
        : counts.overdue > 0
          ? "overdue"
          : counts.later > 0
            ? "later"
            : null;
  const activeToast = toasts[0] ?? null;
  const extraToastCount = Math.max(0, toasts.length - 1);

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">MailMind</div>
        <button className="add-cta" onClick={() => setAddOpen(true)}>+ Set Reminder</button>

        <div className="nav-label">Schedule</div>
        {(["today", "week", "later", "overdue"] as ReminderBucket[]).map((k) => (
          <button key={k} className={`nav-btn ${tab === k ? "active" : ""}`} onClick={() => setTab(k)}>
            {tabTitle[k]} <span className="nav-badge">{counts[k]}</span>
          </button>
        ))}
        <button className={`nav-btn ${tab === "mail" ? "active" : ""}`} onClick={() => setTab("mail")}>
          All Mail
        </button>

        <div className="nav-label">Alerts &amp; Progress</div>
        <button className={`nav-btn ${tab === "notifications" ? "active" : ""}`} onClick={() => setTab("notifications")}>
          Notifications {unreadCount > 0 && <span className="nav-badge red">{unreadCount}</span>}
        </button>
        <button className="nav-btn" onClick={() => setDrawerOpen(true)}>
          Work Done Chart
        </button>
        <button className={`nav-btn ${tab === "done" ? "active" : ""}`} onClick={() => setTab("done")}>
          Completed <span className="nav-badge">{counts.done}</span>
        </button>

        <div className="spacer" />
        <button className="nav-btn" onClick={() => void syncGmail()} disabled={syncing}>
          {syncing ? "Syncing…" : "Sync Gmail"}
        </button>
        <button className="nav-btn" onClick={() => { if ("Notification" in window) void Notification.requestPermission(); }}>
          Enable OS popups
        </button>
        <button className="nav-btn" onClick={() => setDark((d) => !d)}>
          {dark ? "Light mode" : "Dark mode"}
        </button>
        <button className="nav-btn" onClick={() => void signOut()}>Sign out ({user.displayName || user.email})</button>
        <button className="nav-btn" style={{ color: "var(--high-fg)" }} onClick={() => void deleteAccount()}>Delete account &amp; data</button>
      </aside>

      <div className="main">
        {/* Minimal header: clean page title only */}
        <header className="topbar">
          <div className="page-title">{tabTitle[tab]}</div>
        </header>

        <div className="container">
          <div className="stats-grid">
            <div className="stat-card" onClick={() => setTab("today")}><div className="stat-k">Due Today</div><div className="stat-v">{counts.today}</div></div>
            <div className="stat-card" onClick={() => setTab("week")}><div className="stat-k">This Week</div><div className="stat-v">{counts.week}</div></div>
            <div className="stat-card" onClick={() => setTab("notifications")}><div className="stat-k">Unread Alerts</div><div className="stat-v red">{unreadCount}</div></div>
            <div className="stat-card" onClick={() => setDrawerOpen(true)}><div className="stat-k">Work Done</div><div className="stat-v green">{counts.done}</div></div>
          </div>

          {syncError && (
            <div className="sync-banner error" role="alert">
              <span>{syncError}</span>
              <div className="sync-banner-actions">
                {(syncErrorCode === "gmail_api_disabled" || syncErrorCode === "gmail_api_forbidden") && (
                  <a
                    className="btn btn-primary"
                    href={GMAIL_API_LIBRARY_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Enable Gmail API
                  </a>
                )}
                {(needsReconnect || syncErrorCode === "gmail_api_forbidden" || syncErrorCode === "gmail_scope_missing") && (
                  <a className="btn btn-primary" href="/api/auth/google">Reconnect</a>
                )}
                <button className="btn" onClick={() => void syncGmail()} disabled={syncing}>Retry</button>
              </div>
            </div>
          )}

          {!syncError && (syncing || statusMsg) && (
            <div className="sync-banner">
              <span>{statusMsg}</span>
              <div className="sync-banner-actions">
                {syncing && (
                  <button className="btn" onClick={() => { stopSyncRef.current = true; }}>Stop</button>
                )}
                {!syncing && syncResume && (
                  <button className="btn btn-primary" onClick={() => void syncGmail(syncResume)}>Continue sync</button>
                )}
                {!syncing && (
                  <button className="btn" onClick={() => void syncGmail()}>Sync all again</button>
                )}
              </div>
            </div>
          )}

          {tab === "mail" ? (
            <>
              <form
                className="mail-toolbar"
                onSubmit={(e) => {
                  e.preventDefault();
                  void loadMail({ reset: true, q: mailQuery, includeAll: mailIncludeAll, accountId: mailAccountId });
                }}
              >
                <input
                  type="search"
                  placeholder="Search Gmail (subject, sender, keyword)…"
                  value={mailQuery}
                  onChange={(e) => setMailQuery(e.target.value)}
                />
                {mailAccounts.length > 1 && (
                  <select
                    value={mailAccountId}
                    onChange={(e) => {
                      const nextId = Number(e.target.value);
                      setMailAccountId(nextId);
                      void loadMail({ reset: true, accountId: nextId });
                    }}
                  >
                    {mailAccounts.map((a) => (
                      <option key={a.id} value={a.id}>{a.email}</option>
                    ))}
                  </select>
                )}
                <label className="mail-toggle">
                  <input
                    type="checkbox"
                    checked={mailIncludeAll}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setMailIncludeAll(next);
                      void loadMail({ reset: true, includeAll: next });
                    }}
                  />
                  Include Trash &amp; Spam
                </label>
                <button type="submit" className="btn btn-primary" disabled={mailLoading}>
                  {mailLoading ? "Loading…" : "Search"}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={mailLoading}
                  onClick={() => void loadMail({ reset: true })}
                >
                  Refresh
                </button>
              </form>

              {mailError && (
                <div className="sync-banner error" role="alert">
                  <span>{mailError}</span>
                  <div className="sync-banner-actions">
                    <a className="btn btn-primary" href="/api/auth/google">Reconnect</a>
                    <button className="btn" onClick={() => void loadMail({ reset: true })}>Retry</button>
                  </div>
                </div>
              )}

              {mailItems.length > 0 && (
                <div className="mail-count">
                  Showing {mailItems.length} of ~{Math.max(mailEstimate, mailItems.length)} email{mailItems.length === 1 ? "" : "s"} in Gmail
                </div>
              )}

              <div className="mail-list">
                {mailLoading && mailItems.length === 0 ? (
                  <div className="empty"><h3>Loading Gmail…</h3><p>Fetching your emails directly from Gmail.</p></div>
                ) : mailItems.length === 0 ? (
                  <div className="empty">
                    <h3>No emails found</h3>
                    <p>Try clearing your search filter or enabling &ldquo;Include Trash &amp; Spam&rdquo;.</p>
                  </div>
                ) : (
                  mailItems.map((m) => {
                    const mailUrl = getGmailUrl("EMAIL", m.accountEmail, m.externalId);
                    const badges = m.labels.filter((l) => DISPLAY_LABELS.has(l)).slice(0, 4);
                    return (
                      <div key={`${m.accountEmail}:${m.externalId}`} className="mail-row">
                        <div className="mail-row-head">
                          <div className="mail-row-subject">{m.subject}</div>
                          <div className="mail-row-date">{fmtDT(m.receivedAtMillis)}</div>
                        </div>
                        <div className="rem-meta"><span>From: {m.sender || m.accountEmail}</span></div>
                        {m.snippet && <div className="mail-row-snippet">{m.snippet}</div>}
                        <div className="mail-row-foot">
                          {badges.map((lbl) => (
                            <span key={lbl} className="tag src">{formatGmailLabel(lbl)}</span>
                          ))}
                          {m.reminderId && (
                            <button
                              type="button"
                              className="btn btn-wa btn-sm"
                              onClick={() => setPendingFocusId(m.reminderId!)}
                            >
                              View Reminder
                            </button>
                          )}
                          {mailUrl && (
                            <a className="btn btn-sm push" href={mailUrl} target="_blank" rel="noopener noreferrer">
                              Go to Mail
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {mailNextToken && (
                <div className="load-more-row">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={mailLoading}
                    onClick={() => void loadMail({ reset: false, pageToken: mailNextToken })}
                  >
                    {mailLoading ? "Loading…" : "Load more emails"}
                  </button>
                </div>
              )}
            </>
          ) : tab === "notifications" ? (
            <>
              {notifications.length > 0 && (
                <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
                  <button className="btn" onClick={() => void markAllRead()}>Mark all read</button>
                </div>
              )}
              <div className="cards-grid">
                {notifications.length === 0 ? (
                  <div className="empty">
                    <h3>No alerts yet</h3>
                    <p>Scheduled 6:30 AM morning reminders and completion checks appear here when due.</p>
                    <div className="empty-actions">
                      <button className="btn btn-primary" onClick={() => void syncGmail()} disabled={syncing}>
                        {syncing ? "Syncing…" : "Sync Gmail"}
                      </button>
                      <button className="btn" onClick={() => setAddOpen(true)}>+ Set Reminder</button>
                    </div>
                  </div>
                ) : (
                  notifications.map((n) => {
                    const linked = n.reminderId ? reminderById.get(n.reminderId) : undefined;
                    const mailUrl = linked ? getGmailUrl(linked.sourceType, linked.sourceId, linked.externalId) : null;
                    return (
                    <div
                      key={n.id}
                      className={`rem-card prio-${n.kind === "FOLLOWUP" ? "HIGH" : "LOW"} ${n.isRead ? "" : "unread"}`}
                      onClick={() => { if (n.reminderId) setPendingFocusId(n.reminderId); }}
                      style={{ cursor: n.reminderId ? "pointer" : "default" }}
                    >
                      <div className="tags">
                        <span className="tag cat">{n.kind === "FOLLOWUP" ? "Completion Check" : n.kind === "MORNING" ? "Morning 6:30 AM" : "Due Alert"}</span>
                        <span className="tag src">{n.sender || n.sourceType}</span>
                      </div>
                      <div className="rem-title">{n.title}</div>
                      <div className="rem-meta"><span>{n.message}</span></div>
                      <div className="card-actions" onClick={(e) => e.stopPropagation()}>
                        {n.reminderId && (
                          <>
                            <button className="btn btn-wa" onClick={() => void patchReminder(n.reminderId!, "done")}>Yes, Done</button>
                            <button className="btn" onClick={() => void patchReminder(n.reminderId!, "snooze_1h")}>Snooze 1h</button>
                            {mailUrl && (
                              <a className="btn" href={mailUrl} target="_blank" rel="noopener noreferrer">Go to Mail</a>
                            )}
                            <button className="btn btn-danger-ghost push" onClick={() => void removeReminder(n.reminderId!)}>Remove</button>
                          </>
                        )}
                      </div>
                    </div>
                    );
                  })
                )}
              </div>
            </>
          ) : (
            <div className="cards-grid">
              {visibleReminders.length === 0 ? (
                <div className="empty">
                  <h3>{syncing ? "Checking your Gmail…" : firstNonEmptyBucket && firstNonEmptyBucket !== tab ? `Nothing in ${tabTitle[tab]}` : "You\u2019re all caught up"}</h3>
                  <p>
                    {syncing
                      ? "Scanning your recent emails for upcoming deadlines."
                      : firstNonEmptyBucket && firstNonEmptyBucket !== tab
                        ? `You have ${counts[firstNonEmptyBucket]} item${counts[firstNonEmptyBucket] === 1 ? "" : "s"} in ${tabTitle[firstNonEmptyBucket]}${lastSyncedAt > 0 ? ` · last synced ${fmtDT(lastSyncedAt)}` : ""}.`
                        : lastSyncedAt > 0
                          ? `Last synced ${fmtDT(lastSyncedAt)}. Check Overdue, Later, or add a reminder.`
                          : "Sync your Gmail account or add a reminder manually."}
                  </p>
                  <div className="empty-actions">
                    {firstNonEmptyBucket && firstNonEmptyBucket !== tab && (
                      <button className="btn btn-primary" onClick={() => setTab(firstNonEmptyBucket)}>
                        View {tabTitle[firstNonEmptyBucket]} ({counts[firstNonEmptyBucket]})
                      </button>
                    )}
                    <button className={`btn ${firstNonEmptyBucket && firstNonEmptyBucket !== tab ? "" : "btn-primary"}`} onClick={() => void syncGmail()} disabled={syncing}>
                      {syncing ? "Syncing…" : "Sync Gmail"}
                    </button>
                    <button className="btn" onClick={() => setAddOpen(true)}>+ Set Reminder</button>
                  </div>
                </div>
              ) : (
                visibleReminders.map((r) => {
                  const mailUrl = getGmailUrl(r.sourceType, r.sourceId, r.externalId);
                  return (
                  <div
                    key={r.id}
                    id={`reminder-${r.id}`}
                    className={`rem-card prio-${r.priority} ${highlightedId === r.id ? "highlighted" : ""}`}
                  >
                    <div className="tags">
                      <span className={`tag ${r.priority}`}>{r.priority}</span>
                      <span className="tag cat">{CAT_LABELS[r.taskCategory] ?? "Important Work"}</span>
                      <span className="tag src">{r.sourceType}</span>
                    </div>
                    <div className="rem-title">{r.title}</div>
                    <div className="rem-meta">
                      <span>Due: <strong>{fmtDT(r.deadlineMillis)}</strong></span>
                      <span>From: {r.sender || r.sourceId}</span>
                    </div>
                    {r.sourceSentence && <div className="quote">&ldquo;{r.sourceSentence}&rdquo;</div>}
                    <div className="card-actions">
                      {r.status === "DONE" ? (
                        <button className="btn" onClick={() => void patchReminder(r.id, "reopen")}>Reopen</button>
                      ) : (
                        <>
                          <button className="btn btn-wa" onClick={() => void patchReminder(r.id, "done")}>Done</button>
                          <button className="btn" onClick={() => void patchReminder(r.id, "snooze_1h")}>Snooze 1h</button>
                        </>
                      )}
                      {mailUrl && (
                        <a className="btn" href={mailUrl} target="_blank" rel="noopener noreferrer">Go to Mail</a>
                      )}
                      <button className="btn btn-danger-ghost push" onClick={() => void removeReminder(r.id)}>Remove</button>
                    </div>
                  </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>

      {/* Mobile bottom nav */}
      <nav className="bottom-nav">
        <button className={`bnav-btn ${tab === "today" ? "active" : ""}`} onClick={() => setTab("today")}>Today</button>
        <button className={`bnav-btn ${tab === "week" ? "active" : ""}`} onClick={() => setTab("week")}>Week</button>
        <button className={`bnav-btn ${tab === "notifications" ? "active" : ""}`} onClick={() => setTab("notifications")}>Alerts{unreadCount ? ` (${unreadCount})` : ""}</button>
        <button className="bnav-btn" onClick={() => setDrawerOpen(true)}>Chart</button>
        <button className={`bnav-btn ${moreOpen ? "active" : ""}`} onClick={() => setMoreOpen(true)}>More</button>
      </nav>

      {/* Mobile More sheet */}
      {moreOpen && (
        <div className="sheet-backdrop" onClick={() => setMoreOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-head">
              <div>
                <strong>{user.displayName || "Account"}</strong>
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{user.email}</div>
              </div>
              <button className="btn" onClick={() => setMoreOpen(false)}>Close</button>
            </div>
            <div className="sheet-grid">
              <button className="btn btn-primary" onClick={() => { setMoreOpen(false); setAddOpen(true); }}>+ Set Reminder</button>
              <button className="btn" onClick={() => { setMoreOpen(false); void syncGmail(); }} disabled={syncing}>{syncing ? "Syncing…" : "Sync Gmail"}</button>
              <button className="btn" onClick={() => { setTab("mail"); setMoreOpen(false); }}>All Mail</button>
              <button className="btn" onClick={() => { setTab("later"); setMoreOpen(false); }}>Later ({counts.later})</button>
              <button className="btn" onClick={() => { setTab("overdue"); setMoreOpen(false); }}>Overdue ({counts.overdue})</button>
              <button className="btn" onClick={() => { setTab("done"); setMoreOpen(false); }}>Completed ({counts.done})</button>
              <button className="btn" onClick={() => { setDrawerOpen(true); setMoreOpen(false); }}>Work Done Chart</button>
              <button className="btn" onClick={() => { if ("Notification" in window) void Notification.requestPermission(); setMoreOpen(false); }}>Enable alerts</button>
              <button className="btn" onClick={() => setDark((d) => !d)}>{dark ? "Light mode" : "Dark mode"}</button>
            </div>
            <button className="btn btn-danger-ghost" style={{ width: "100%", marginTop: 10 }} onClick={() => void signOut()}>Sign out</button>
            <button className="btn btn-danger-ghost" style={{ width: "100%", marginTop: 6 }} onClick={() => { setMoreOpen(false); void deleteAccount(); }}>Delete account &amp; data</button>
          </div>
        </div>
      )}

      {/* Slide-out Work Done drawer */}
      {drawerOpen && (
        <>
          <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)} />
          <aside className="drawer">
            <div className="drawer-head">
              <div><strong>Work Done</strong></div>
              <button className="btn" onClick={() => setDrawerOpen(false)}>Close</button>
            </div>
            <div className="drawer-body">
              <div className="seg">
                {(["day", "month", "year"] as const).map((r) => (
                  <button
                    key={r}
                    className={chartRange === r ? "active" : ""}
                    onClick={() => {
                      setChartRange(r);
                      const nowStr = toYmd(Date.now());
                      setChartValue(r === "day" ? nowStr : r === "month" ? nowStr.slice(0, 7) : nowStr.slice(0, 4));
                    }}
                  >
                    {r[0].toUpperCase() + r.slice(1)}
                  </button>
                ))}
              </div>
              <div className="picker-row">
                {chartRange === "day" && <input type="date" value={chartValue} onChange={(e) => setChartValue(e.target.value)} />}
                {chartRange === "month" && <input type="month" value={chartValue} onChange={(e) => setChartValue(e.target.value)} />}
                {chartRange === "year" && (
                  <select value={chartValue} onChange={(e) => setChartValue(e.target.value)}>
                    <option value="2025">2025</option>
                    <option value="2026">2026</option>
                    <option value="2027">2027</option>
                  </select>
                )}
              </div>
              {workDone && (
                <>
                  <div className="chart-box">
                    <div style={{ fontWeight: 700, marginBottom: 10 }}>
                      {workDone.completed} / {workDone.total} completed ({workDone.pct}%)
                    </div>
                    <svg width="100%" height="150" viewBox="0 0 360 150">
                      <line x1="8" y1="126" x2="352" y2="126" stroke="var(--border-strong)" strokeWidth="1" />
                      {(() => {
                        const maxV = Math.max(1, ...workDone.buckets.map((b) => b.completed + b.pending + b.overdue));
                        const slot = 344 / Math.max(1, workDone.buckets.length);
                        const bw = Math.min(26, slot * 0.56);
                        return workDone.buckets.map((b, i) => {
                          const x = 8 + i * slot + (slot - bw) / 2;
                          let y = 126;
                          const scale = 104 / maxV;
                          const parts: Array<[number, string]> = [
                            [b.completed, "var(--low)"],
                            [b.pending, "var(--primary)"],
                            [b.overdue, "var(--high)"]
                          ];
                          return (
                            <g key={`${b.label}-${i}`}>
                              {parts.map(([val, col], pi) => {
                                const h = val * scale;
                                if (h <= 0) return null;
                                y -= h;
                                return <rect key={pi} x={x} y={y} width={bw} height={h} rx="3" fill={col} />;
                              })}
                              <text x={x + bw / 2} y="143" textAnchor="middle" fontSize="10" fill="var(--text-muted)">{b.label}</text>
                            </g>
                          );
                        });
                      })()}
                    </svg>
                  </div>
                  {workDone.tasks.map((t) => (
                    <div key={t.id} className="drawer-task">
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 650, fontSize: 13.5, textDecoration: t.status === "DONE" ? "line-through" : "none" }}>{t.title}</div>
                        <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>{CAT_LABELS[t.taskCategory] ?? "Task"} · {fmtDT(t.deadlineMillis)}</div>
                      </div>
                      {t.status !== "DONE" && <button className="btn btn-primary" onClick={() => void patchReminder(t.id, "done")}>Done</button>}
                      <button className="btn btn-danger-ghost" onClick={() => void removeReminder(t.id)}>Remove</button>
                    </div>
                  ))}
                </>
              )}
            </div>
          </aside>
        </>
      )}

      {/* Single compact, dismissible heads-up toast + summary count (never buries the dashboard) */}
      {activeToast && (() => {
        const linked = activeToast.reminderId ? reminderById.get(activeToast.reminderId) : undefined;
        const mailUrl = linked ? getGmailUrl(linked.sourceType, linked.sourceId, linked.externalId) : null;
        return (
          <div className="wa-stack" role="status" aria-live="polite">
            <div
              className="wa-toast"
              onClick={() => {
                if (activeToast.reminderId) setPendingFocusId(activeToast.reminderId);
                setToasts((prev) => prev.filter((x) => x.id !== activeToast.id));
              }}
              style={{ cursor: activeToast.reminderId ? "pointer" : "default" }}
            >
              <div className="wa-toast-head">
                <div className="wa-toast-kicker">
                  MailMind · {activeToast.kind === "FOLLOWUP" ? "Completed?" : activeToast.kind === "MORNING" ? "Morning 6:30 AM" : "Due"}
                </div>
                <button
                  type="button"
                  className="icon-close"
                  aria-label="Dismiss notification"
                  onClick={(e) => {
                    e.stopPropagation();
                    setToasts((prev) => prev.filter((x) => x.id !== activeToast.id));
                  }}
                >
                  &times;
                </button>
              </div>
              <div className="wa-toast-title">{activeToast.title}</div>
              <div className="wa-toast-msg">{activeToast.message}</div>
              {activeToast.reminderId && (
                <div className="wa-toast-actions" onClick={(e) => e.stopPropagation()}>
                  <button className="btn btn-wa btn-sm" onClick={() => void patchReminder(activeToast.reminderId!, "done")}>Yes, Done</button>
                  <button className="btn btn-sm" onClick={() => void patchReminder(activeToast.reminderId!, "snooze_1h")}>+1h</button>
                  {mailUrl && (
                    <a
                      className="btn btn-sm"
                      href={mailUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setToasts((prev) => prev.filter((x) => x.id !== activeToast.id))}
                    >
                      Go to Mail
                    </a>
                  )}
                  <button className="btn btn-danger-ghost btn-sm push" onClick={() => void removeReminder(activeToast.reminderId!)}>Remove</button>
                </div>
              )}
            </div>
            {extraToastCount > 0 && (
              <div className="wa-toast-more">
                <span>+{extraToastCount} more alert{extraToastCount === 1 ? "" : "s"}</span>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => { setTab("notifications"); setToasts([]); }}
                  >
                    View all
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setToasts([])}
                  >
                    Dismiss all
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Add reminder modal */}
      {addOpen && (
        <div className="modal-backdrop" onClick={() => setAddOpen(false)}>
          <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={(e) => void saveReminder(e)}>
            <h2 style={{ marginBottom: 14 }}>Set Reminder</h2>
            <div className="field"><label>Title</label><input required value={title} onChange={(e) => setTitle(e.target.value)} /></div>
            <div className="field">
              <label>Task Type</label>
              <select value={category} onChange={(e) => setCategory(e.target.value as TaskCategory | "AUTO")}>
                <option value="AUTO">Auto-detect</option>
                <option value="ASSESSMENT">Assessment</option>
                <option value="INTERVIEW">Interview</option>
                <option value="PAYMENT">Payment</option>
                <option value="MEETING">Meeting</option>
                <option value="IMPORTANT_WORK">Important Work</option>
              </select>
            </div>
            <div className="field">
              <label>Priority</label>
              <select value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
                <option value="HIGH">HIGH</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="LOW">LOW</option>
              </select>
            </div>
            <div className="field"><label>Sender / Source</label><input value={sender} onChange={(e) => setSender(e.target.value)} /></div>
            <div className="field"><label>Deadline</label><input type="datetime-local" required value={when} onChange={(e) => setWhen(e.target.value)} /></div>
            <div className="field"><label>Note</label><textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="btn" onClick={() => setAddOpen(false)}>Cancel</button>
              <button type="submit" className="btn btn-primary">Save &amp; Schedule</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
