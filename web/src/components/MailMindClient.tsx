"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  buildActionSummary,
  DAY_MS,
  getBillingDaysOverdue,
  getBillingSubLabel,
  getCategoryGroup,
  isDayBeforeAlertCandidate,
  isSecurityAlertText,
  mergeDuplicateItems,
  shouldKeepActiveReminder,
  startOfDayWithOffset,
  toYmdWithOffset,
  type CategoryGroup
} from "@/lib/categories";
import type { NotificationDTO, Priority, ReminderDTO, SessionUser, TaskCategory } from "@/lib/types";

type CategoryTab = "work" | "billing" | "other";
type ExtraTab = "done" | "notifications" | "mail";
type TabKey = CategoryTab | ExtraTab;

interface SenderRuleItem {
  id: number;
  senderKey: string;
  rule: "MUTE" | "IMPORTANT";
  createdAt: number;
}

interface AccountInfo {
  id: number;
  email: string;
  display_name: string;
  color?: number;
  is_primary?: boolean;
  enabled: boolean;
  needs_reconnect: boolean;
  last_sync_millis: string | number;
}

function colorIntToHex(color?: number): string {
  if (!color || !Number.isFinite(color)) return "#3B5BDB";
  return `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;
}

function emailInitial(name: string, email: string): string {
  const s = (name || email || "U").trim();
  return s ? s[0].toUpperCase() : "U";
}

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

interface MailDetailState {
  open: boolean;
  loading: boolean;
  error: string | null;
  subject: string;
  sender: string;
  to: string;
  receivedAtMillis: number;
  body: string;
  htmlBody: string | null;
  messageCount: number;
  gmailThreadUrl: string | null;
  gmailExactUrl: string | null;
  reminderId?: number;
}

interface WorkDoneResponse {
  range: "day" | "month" | "year";
  value: string;
  total: number;
  completed: number;
  pending: number;
  overdue: number;
  pct: number;
  allCompletedTotal: number;
  buckets: Array<{ label: string; completed: number; pending: number; overdue: number }>;
  tasks: Array<{ id: number; title: string; taskCategory: string; status: string; deadlineMillis: number; completedAtMillis?: number }>;
}

const CAT_LABELS: Record<string, string> = {
  ASSESSMENT: "Assessment",
  INTERVIEW: "Interview",
  PAYMENT: "Billing",
  MEETING: "Meeting",
  SECURITY: "Security Alert",
  IMPORTANT_WORK: "Important Work"
};

const DISPLAY_LABELS = new Set([
  "INBOX", "IMPORTANT", "STARRED", "SENT", "UNREAD",
  "CATEGORY_PERSONAL", "CATEGORY_UPDATES", "CATEGORY_PROMOTIONS",
  "CATEGORY_SOCIAL", "CATEGORY_FORUMS", "TRASH", "SPAM"
]);

const GMAIL_API_LIBRARY_URL =
  "https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=mailmind-518404";

const SYNC_ERROR_COPY: Record<string, string> = {
  gmail_api_disabled:
    "Gmail API is not enabled in Google Cloud yet. Click Enable Gmail API, turn it on, wait 30 seconds, then tap Retry.",
  gmail_scope_missing:
    "Read-only Gmail permission was not granted. Click Reconnect, tap Continue on Google's screen, and check the Gmail access box.",
  gmail_daily_quota:
    "Google's daily Gmail API quota for this project was reached. Your existing reminders are safe — try again after the quota resets.",
  gmail_api_forbidden:
    "Gmail API access was denied. Enable the Gmail API in Google Cloud or click Reconnect and allow read-only Gmail access.",
  app_rate_limited: "Too many sync clicks in a row. Please wait a minute and tap Continue sync.",
  missing_refresh_token: "Reconnect your Google account so MailMind can read your recent emails.",
  token_refresh_failed: "Your Google session expired. Please reconnect your account.",
  token_expired: "Your Google access expired. Please reconnect your account.",
  rate_limited: "Gmail rate limit reached. Please wait a moment and try syncing again.",
  no_connected_account: "No Google account is connected yet. Please sign in again.",
  sync_failed: "Could not sync Gmail right now. Please try again."
};

function cleanDisplayText(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&(zwnj|zwj|lrm|rlm|shy|ensp|emsp|thinsp);/gi, " ")
    .replace(/[\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202F\u2060-\u206F\uFEFF]+/g, " ")
    .replace(/[\u00A0\u2000-\u200A\u205F\u3000]/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function getGmailUrl(sourceType: string, sourceId: string, externalId: string): string | null {
  if (sourceType !== "EMAIL") return null;
  const cleanId = externalId.trim();
  if (!/^[a-zA-Z0-9_-]{6,64}$/.test(cleanId)) return null;
  const email = sourceId.trim();
  // nocheckbrowser forces the current standard Gmail web UI instead of legacy/basic views.
  const authParam = email && email.includes("@")
    ? `?authuser=${encodeURIComponent(email)}&nocheckbrowser`
    : "?nocheckbrowser";
  return `https://mail.google.com/mail/${authParam}#all/${encodeURIComponent(cleanId)}`;
}

function formatGmailLabel(label: string): string {
  return label.replace("CATEGORY_", "").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

function toYmd(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function startOfDayMillis(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function fmtDT(ms: number): string {
  return new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function fmtTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function fmtDayHeading(ymd: string, now: number): string {
  const todayYmd = toYmd(now);
  const tomorrowYmd = toYmd(startOfDayMillis(now) + DAY_MS);
  const [y, m, d] = ymd.split("-").map(Number);
  const label = new Date(y, m - 1, d).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  if (ymd === todayYmd) return `Today · ${label}`;
  if (ymd === tomorrowYmd) return `Tomorrow · ${label}`;
  return label;
}

function categoryGroupOf(r: ReminderDTO): CategoryGroup {
  return getCategoryGroup(r.taskCategory, r.title, r.subject, r.sourceSentence);
}

function userInitialOf(user: SessionUser): string {
  const source = (user.displayName || user.email || "U").trim();
  return source ? source[0].toUpperCase() : "U";
}

function detectMobileBrowser(): boolean {
  if (typeof window === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia("(max-width: 760px) and (pointer: coarse)").matches;
  }
  return false;
}

export default function MailMindClient({ user }: { user: SessionUser }) {
  const [tab, setTab] = useState<TabKey>("work");
  const [reminders, setReminders] = useState<ReminderDTO[]>([]);
  const [notifications, setNotifications] = useState<NotificationDTO[]>([]);
  const [toasts, setToasts] = useState<NotificationDTO[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState<{ scanned: number; estimated: number; added: number } | null>(null);
  const [accounts, setAccounts] = useState<AccountInfo[]>([]);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [skipGmailPrompt, setSkipGmailPrompt] = useState(false);
  const [gmailConsentChecked, setGmailConsentChecked] = useState(false);
  const [addAccountConsentOpen, setAddAccountConsentOpen] = useState(false);
  const [addAccountChecked, setAddAccountChecked] = useState(false);
  const [activeAccountEmail, setActiveAccountEmail] = useState<string>(user.email);
  const [senderRulesOpen, setSenderRulesOpen] = useState(false);
  const [senderRules, setSenderRules] = useState<SenderRuleItem[]>([]);
  const [aiConfigured, setAiConfigured] = useState<boolean | null>(null);
  const [statusMsg, setStatusMsg] = useState("");
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncErrorCode, setSyncErrorCode] = useState<string | null>(null);
  const [needsReconnect, setNeedsReconnect] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState(0);
  const [highlightedId, setHighlightedId] = useState<number | null>(null);
  const [pendingFocusId, setPendingFocusId] = useState<number | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [chartRange, setChartRange] = useState<"day" | "month" | "year">("day");
  const [chartValue, setChartValue] = useState(toYmd(Date.now()));
  const [workDone, setWorkDone] = useState<WorkDoneResponse | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [dark, setDark] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const autoSyncedRef = useRef(false);
  const stopSyncRef = useRef(false);
  const syncRunningRef = useRef(false);
  const avatarWrapRef = useRef<HTMLDivElement | null>(null);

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
  const [mailDetail, setMailDetail] = useState<MailDetailState | null>(null);
  const [mailViewMode, setMailViewMode] = useState<"html" | "text">("html");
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

  const loadAll = useCallback(async (overrideAccount?: string) => {
    const acct = (overrideAccount ?? activeAccountEmail).trim();
    const tzOffset = new Date().getTimezoneOffset();
    const acctParam = acct ? `&account=${encodeURIComponent(acct)}` : "";
    const nAcctParam = acct ? `&account=${encodeURIComponent(acct)}` : "";
    const [rRes, nRes] = await Promise.all([
      fetch(`/api/reminders?tzOffset=${tzOffset}${acctParam}`, { cache: "no-store" }),
      fetch(`/api/notifications?tzOffset=${tzOffset}${nAcctParam}`, { cache: "no-store" })
    ]);
    if (rRes.ok) {
      const data = (await rRes.json()) as { reminders: ReminderDTO[] };
      setReminders(data.reminders);
    }
    if (nRes.ok) {
      const data = (await nRes.json()) as { notifications: NotificationDTO[] };
      setNotifications(data.notifications);
    }
  }, [activeAccountEmail]);

  const loadWorkDone = useCallback(
    async (range: "day" | "month" | "year", value: string, overrideAccount?: string) => {
      const acct = (overrideAccount ?? activeAccountEmail).trim();
      const tzOffset = new Date().getTimezoneOffset();
      const acctParam = acct ? `&account=${encodeURIComponent(acct)}` : "";
      const res = await fetch(
        `/api/work-done?range=${range}&value=${encodeURIComponent(value)}&tzOffset=${tzOffset}${acctParam}`,
        { cache: "no-store" }
      );
      if (res.ok) {
        setWorkDone((await res.json()) as WorkDoneResponse);
      }
    },
    [activeAccountEmail]
  );

  const loadSenderRules = useCallback(async () => {
    try {
      const res = await fetch("/api/senders", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { rules?: SenderRuleItem[] };
      setSenderRules(data.rules ?? []);
    } catch {
      // Ignore transient sender-rules fetch errors.
    }
  }, []);

  const saveSenderRule = useCallback(
    async (senderValue: string, rule: "MUTE" | "IMPORTANT") => {
      if (!senderValue.trim()) return;
      const displayName = senderValue.includes("<") ? senderValue.slice(0, senderValue.indexOf("<")).trim() : "";
      const res = await fetch("/api/senders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sender: senderValue, displayName, rule })
      });
      if (res.ok) {
        setStatusMsg(
          rule === "MUTE"
            ? `Muted "${senderValue}" — future emails from this sender will be skipped.`
            : `Marked "${senderValue}" as Always Important.`
        );
        await Promise.all([loadSenderRules(), loadAll(), loadWorkDone(chartRange, chartValue)]);
      }
    },
    [loadSenderRules, loadAll, loadWorkDone, chartRange, chartValue]
  );

  const deleteSenderRule = useCallback(
    async (id: number) => {
      const res = await fetch(`/api/senders?id=${encodeURIComponent(String(id))}`, { method: "DELETE" });
      if (res.ok) {
        await loadSenderRules();
      }
    },
    [loadSenderRules]
  );

  const loadAccounts = useCallback(async (): Promise<AccountInfo[]> => {
    try {
      const meRes = await fetch("/api/auth/me", { cache: "no-store" });
      if (!meRes.ok) return [];
      const meData = (await meRes.json()) as { accounts?: AccountInfo[] };
      const list = meData.accounts ?? [];
      setAccounts(list);
      setAccountsLoaded(true);
      return list;
    } catch {
      setAccountsLoaded(true);
      return [];
    }
  }, []);

  const checkAlerts = useCallback(async (overrideAccount?: string) => {
    const acct = (overrideAccount ?? activeAccountEmail).trim();
    const res = await fetch("/api/alerts/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tzOffset: new Date().getTimezoneOffset(), account: acct || undefined })
    });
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
  }, [activeAccountEmail]);

  const openMailViewer = useCallback(
    async (sourceType: string, sourceId: string, externalId: string, fallbackTitle: string, reminderId?: number) => {
      const fallbackUrl = getGmailUrl(sourceType, sourceId, externalId);
      if (sourceType !== "EMAIL" || !fallbackUrl) return;

      setMailViewMode("html");
      setMailDetail({
        open: true,
        loading: true,
        error: null,
        subject: fallbackTitle || "Loading email…",
        sender: sourceId,
        to: "",
        receivedAtMillis: 0,
        body: "",
        htmlBody: null,
        messageCount: 1,
        gmailThreadUrl: fallbackUrl,
        gmailExactUrl: fallbackUrl,
        reminderId
      });

      try {
        const res = await fetch(
          `/api/mail/${encodeURIComponent(externalId.trim())}?account=${encodeURIComponent(sourceId.trim())}`,
          { cache: "no-store" }
        );
        const data = (await res.json()) as {
          ok?: boolean;
          errorCode?: string;
          mail?: {
            subject: string;
            sender: string;
            to: string;
            receivedAtMillis: number;
            body: string;
            htmlBody?: string | null;
            messageCount: number;
            gmailThreadUrl: string;
            gmailExactUrl: string;
          };
        };
        if (res.ok && data.ok && data.mail) {
          setMailDetail({
            open: true,
            loading: false,
            error: null,
            subject: data.mail.subject,
            sender: data.mail.sender,
            to: data.mail.to,
            receivedAtMillis: data.mail.receivedAtMillis,
            body: data.mail.body,
            htmlBody: data.mail.htmlBody ?? null,
            messageCount: data.mail.messageCount,
            gmailThreadUrl: data.mail.gmailThreadUrl,
            gmailExactUrl: data.mail.gmailExactUrl,
            reminderId
          });
          setMailViewMode(data.mail.htmlBody ? "html" : "text");
        } else {
          const msg =
            data.errorCode === "not_found"
              ? "This email is no longer in Gmail (it may have been deleted). Your saved reminder quote is still kept."
              : SYNC_ERROR_COPY[data.errorCode ?? ""] ?? "Could not load this email right now.";
          setMailDetail((prev) => (prev ? { ...prev, loading: false, error: msg } : null));
        }
      } catch {
        setMailDetail((prev) =>
          prev ? { ...prev, loading: false, error: "Could not load this email right now." } : null
        );
      }
    },
    []
  );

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

  const syncGmail = useCallback(async (resume?: { accountIndex: number; pageToken: string | null }, targetEmail?: string) => {
    if (syncRunningRef.current) return;
    syncRunningRef.current = true;
    stopSyncRef.current = false;
    setSyncing(true);
    setSyncError(null);
    setSyncErrorCode(null);
    setSyncResume(null);
    const scopedEmail = (targetEmail ?? activeAccountEmail).trim();
    let totalScanned = 0;
    let totalMatched = 0;
    let totalAdded = 0;
    let estimatedTotal = 0;
    let accountIndex = resume?.accountIndex ?? 0;
    let pageToken: string | null = resume?.pageToken ?? null;
    let hasMore = true;
    let batches = 0;
    let consecutiveRetries = 0;
    const MAX_CONSECUTIVE_RETRIES = 5;

    const sleepWithCancel = async (ms: number, onTick?: (secondsLeft: number) => void) => {
      const end = Date.now() + ms;
      while (Date.now() < end && !stopSyncRef.current) {
        if (onTick) {
          onTick(Math.max(1, Math.ceil((end - Date.now()) / 1000)));
        }
        await new Promise((resolve) => setTimeout(resolve, Math.min(1000, Math.max(50, end - Date.now()))));
      }
    };

    setSyncProgress({ scanned: 0, estimated: 0, added: 0 });
    setStatusMsg("Starting full Gmail analysis…");
    try {
      while (hasMore && !stopSyncRef.current) {
        if (batches > 0 && consecutiveRetries === 0) {
          // Gentle pacing between pages so Gmail's quota stays healthy through the entire mailbox.
          await sleepWithCancel(1200);
          if (stopSyncRef.current) break;
        }

        let res: Response;
        let d: {
          ok?: boolean;
          scanned?: number;
          matched?: number;
          added?: number;
          estimatedTotal?: number;
          hasMore?: boolean;
          nextPageToken?: string | null;
          nextAccountIndex?: number;
          errorCode?: string | null;
          retryAfterSeconds?: number;
        };

        try {
          res = await fetch("/api/sync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              accountIndex,
              pageToken,
              pageSize: 25,
              tzOffset: new Date().getTimezoneOffset(),
              accountEmail: scopedEmail || undefined
            })
          });
          d = (await res.json()) as typeof d;
        } catch {
          consecutiveRetries++;
          if (consecutiveRetries > MAX_CONSECUTIVE_RETRIES) {
            setSyncResume({ accountIndex, pageToken });
            setSyncErrorCode("sync_failed");
            setSyncError(`Connection interrupted after checking ${totalScanned} emails. Tap Retry to resume.`);
            setStatusMsg("");
            return;
          }
          const waitSec = Math.min(5 * consecutiveRetries, 30);
          await sleepWithCancel(waitSec * 1000, (left) => {
            setStatusMsg(`Network hiccup · retrying automatically in ${left}s (${totalScanned} checked)`);
          });
          continue;
        }

        if (!res.ok || d.ok === false || d.errorCode === "rate_limited" || d.errorCode === "app_rate_limited") {
          const code = d.errorCode ?? "sync_failed";
          // Auto-wait and resume automatically on transient Gmail or app rate limits (no manual click needed).
          if (code === "rate_limited" || code === "app_rate_limited") {
            consecutiveRetries++;
            if (consecutiveRetries > MAX_CONSECUTIVE_RETRIES) {
              setSyncResume({
                accountIndex: d.nextAccountIndex ?? accountIndex,
                pageToken: d.nextPageToken ?? pageToken
              });
              setSyncErrorCode(code);
              setSyncError(`Gmail is still throttling after checking ${totalScanned} emails. Try again in a minute.`);
              setStatusMsg("");
              await loadAll();
              return;
            }
            const nextAcct = d.nextAccountIndex ?? accountIndex;
            const nextTok = d.nextPageToken ?? pageToken;
            accountIndex = nextAcct;
            pageToken = nextTok;
            const waitSec = Math.min(
              d.retryAfterSeconds ? Number(d.retryAfterSeconds) + 2 : 15 * consecutiveRetries,
              60
            );
            await sleepWithCancel(waitSec * 1000, (left) => {
              const estLabel = estimatedTotal > totalScanned ? ` / ~${estimatedTotal}` : "";
              setStatusMsg(
                `Gmail requested a brief pause · resuming automatically in ${left}s (${totalScanned}${estLabel} checked · ${totalAdded} found)`
              );
            });
            continue;
          }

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
          await loadAll();
          return;
        }

        consecutiveRetries = 0;
        batches++;
        totalScanned += d.scanned ?? 0;
        totalMatched += d.matched ?? 0;
        totalAdded += d.added ?? 0;
        if ((d.estimatedTotal ?? 0) > estimatedTotal) {
          estimatedTotal = d.estimatedTotal ?? 0;
        }
        hasMore = Boolean(d.hasMore);
        pageToken = d.nextPageToken ?? null;
        accountIndex = d.nextAccountIndex ?? accountIndex + 1;
        setNeedsReconnect(false);
        setLastSyncedAt(Date.now());
        setSyncProgress({ scanned: totalScanned, estimated: estimatedTotal, added: totalAdded });

        const estLabel = estimatedTotal > totalScanned ? ` / ~${estimatedTotal}` : "";
        setStatusMsg(
          hasMore
            ? `Analyzing all mail… ${totalScanned}${estLabel} emails checked · ${totalAdded} new deadline${totalAdded === 1 ? "" : "s"}`
            : totalAdded > 0
              ? `Finished analyzing all ${totalScanned} emails · added ${totalAdded} new deadline${totalAdded === 1 ? "" : "s"}`
              : totalMatched > 0
                ? `Finished analyzing all ${totalScanned} emails · schedule is up to date`
                : `Finished analyzing all ${totalScanned} emails · no deadline dates found`
        );
        if ((d.added ?? 0) > 0 || batches === 1) {
          await loadAll();
        }
      }

      if (stopSyncRef.current && hasMore) {
        setSyncResume({ accountIndex, pageToken });
        setStatusMsg(`Paused after analyzing ${totalScanned} emails (${totalAdded} new).`);
      } else {
        setSyncResume(null);
      }
      await loadAll(scopedEmail || undefined);
      await checkAlerts();
    } finally {
      syncRunningRef.current = false;
      setSyncing(false);
    }
  }, [loadAll, checkAlerts, activeAccountEmail]);

  const switchAccount = useCallback(
    async (acct: AccountInfo) => {
      setUserMenuOpen(false);
      setActiveAccountEmail(acct.email);
      setMailAccountId(acct.id);
      setMailItems([]);
      setMailNextToken(null);
      setMailLoadedOnce(false);
      setStatusMsg("");
      setSyncError(null);
      setNeedsReconnect(Boolean(acct.needs_reconnect));
      await Promise.all([
        loadAll(acct.email),
        loadWorkDone(chartRange, chartValue, acct.email)
      ]);
      if (tab === "mail") {
        void loadMail({ reset: true, accountId: acct.id });
      }
    },
    [loadAll, loadWorkDone, chartRange, chartValue, tab, loadMail]
  );

  const unlinkAccount = useCallback(
    async (acct: AccountInfo) => {
      const ok = window.confirm(
        `Remove ${acct.email}? Its Google token will be revoked and only its reminders will be deleted.`
      );
      if (!ok) return;
      const res = await fetch(`/api/accounts/${acct.id}`, { method: "DELETE" });
      if (!res.ok) {
        setSyncError("Could not remove that linked account right now.");
        return;
      }
      const updated = await loadAccounts();
      if (activeAccountEmail.toLowerCase() === acct.email.toLowerCase()) {
        const primary = updated.find((a) => a.is_primary) ?? updated[0];
        if (primary) {
          await switchAccount(primary);
        } else {
          setActiveAccountEmail(user.email);
          await loadAll(user.email);
        }
      }
    },
    [loadAccounts, activeAccountEmail, switchAccount, loadAll, user.email]
  );

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
    const urlParams = new URLSearchParams(window.location.search);
    const linkedEmailParam = (urlParams.get("linkedAccount") ?? "").trim();
    const paramId = Number(urlParams.get("reminderId") ?? "0");
    let cleaned = false;
    if (Number.isInteger(paramId) && paramId > 0) {
      setPendingFocusId(paramId);
      urlParams.delete("reminderId");
      cleaned = true;
    }
    if (linkedEmailParam) {
      urlParams.delete("linkedAccount");
      cleaned = true;
    }
    if (cleaned) {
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

    void loadAll(linkedEmailParam || undefined);
    void checkAlerts();
    void loadSenderRules();
    void fetch("/api/health", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { aiTriageConfigured?: boolean }) => setAiConfigured(Boolean(d.aiTriageConfigured)))
      .catch(() => setAiConfigured(false));

    if (!autoSyncedRef.current) {
      autoSyncedRef.current = true;
      void (async () => {
        const list = await loadAccounts();
        if (linkedEmailParam) {
          const linked = list.find((a) => a.email.toLowerCase() === linkedEmailParam.toLowerCase());
          if (linked) {
            setActiveAccountEmail(linked.email);
            setMailAccountId(linked.id);
            setNeedsReconnect(false);
            setLastSyncedAt(Number(linked.last_sync_millis || 0));
            await syncGmail(undefined, linked.email);
            return;
          }
        }
        const primary = list.find((a) => a.is_primary) ?? list[0];
        if (primary) {
          setActiveAccountEmail(primary.email);
          setMailAccountId(primary.id);
          if (primary.needs_reconnect) setNeedsReconnect(true);
          const latest = Number(primary.last_sync_millis || 0);
          setLastSyncedAt(latest);
          if (latest === 0) {
            await syncGmail(undefined, primary.email);
          }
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
    // Run initial bootstrap once on mount; account switches trigger explicit reloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!userMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (avatarWrapRef.current && !avatarWrapRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [userMenuOpen]);

  useEffect(() => {
    if (!pendingFocusId || reminders.length === 0) return;
    const match = reminders.find((r) => r.id === pendingFocusId);
    if (!match) return;
    const grp = categoryGroupOf(match);
    const targetTab: TabKey =
      match.status === "DONE" ? "done" : grp === "security" ? "notifications" : grp;
    setTab(targetTab);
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
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
    const themeHex = dark ? "#111A2E" : "#FFFFFF";
    const metas = document.querySelectorAll('meta[name="theme-color"]');
    if (metas.length > 0) {
      metas.forEach((m) => m.setAttribute("content", themeHex));
    } else {
      const meta = document.createElement("meta");
      meta.name = "theme-color";
      meta.content = themeHex;
      document.head.appendChild(meta);
    }
  }, [dark]);

  useEffect(() => {
    const update = () => setIsMobile(detectMobileBrowser());
    update();
    const mq = typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 760px) and (pointer: coarse)") : null;
    if (mq?.addEventListener) {
      mq.addEventListener("change", update);
      return () => mq.removeEventListener("change", update);
    }
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  async function patchReminder(id: number, action: "done" | "snooze_1h" | "reopen") {
    const res = await fetch(`/api/reminders/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action })
    });
    if (!res.ok) return;
    setToasts((prev) => prev.filter((t) => t.reminderId !== id));
    await loadAll();
    // Keep Work Done chart always synced in real time when Done / Reopen is clicked.
    await loadWorkDone(chartRange, chartValue);
  }

  async function removeReminder(id: number) {
    const res = await fetch(`/api/reminders/${id}`, { method: "DELETE" });
    if (!res.ok) return;
    setToasts((prev) => prev.filter((t) => t.reminderId !== id));
    await loadAll();
    await loadWorkDone(chartRange, chartValue);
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
    await loadWorkDone(chartRange, chartValue);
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
  const tzOffset = new Date().getTimezoneOffset();
  const weekStart = startOfDayWithOffset(now, tzOffset);
  const weekEnd = weekStart + 7 * DAY_MS;
  const weekRangeLabel = `${new Date(weekStart).toLocaleDateString([], { month: "short", day: "numeric" })} – ${new Date(weekEnd - DAY_MS).toLocaleDateString([], { month: "short", day: "numeric" })}`;

  // Enforce retention policy on the client too:
  // - Work / Other (events, assessments, etc.): present & future only.
  // - Billing: past 7 days overdue (daily reminder) + present & future.
  const activeReminders = reminders.filter(
    (r) => r.status === "ACTIVE" && shouldKeepActiveReminder(categoryGroupOf(r), r.deadlineMillis, now, tzOffset)
  );
  const securityAlerts = activeReminders
    .filter((r) => categoryGroupOf(r) === "security")
    .sort((a, b) => b.deadlineMillis - a.deadlineMillis);

  const billingOverdue = activeReminders
    .filter((r) => categoryGroupOf(r) === "billing" && r.deadlineMillis < weekStart)
    .sort((a, b) => a.deadlineMillis - b.deadlineMillis);

  const counts = {
    work: activeReminders.filter((r) => categoryGroupOf(r) === "work").length,
    billing: activeReminders.filter((r) => categoryGroupOf(r) === "billing").length,
    other: activeReminders.filter((r) => categoryGroupOf(r) === "other").length,
    security: securityAlerts.length,
    billingOverdue: billingOverdue.length,
    done: reminders.filter((r) => r.status === "DONE").length
  };
  const unreadCount = notifications.filter((n) => !n.isRead).length;

  const tabTitle: Record<TabKey, string> = {
    work: "Work",
    billing: "Billing",
    other: "Other",
    notifications: "Notifications",
    done: "Completed",
    mail: "All Mail"
  };

  const reminderById = new Map(reminders.map((r) => [r.id, r]));
  const isCategoryTab = tab === "work" || tab === "billing" || tab === "other";

  const rawTabReminders = isCategoryTab
    ? activeReminders.filter((r) => categoryGroupOf(r) === tab).sort((a, b) => a.deadlineMillis - b.deadlineMillis)
    : tab === "done"
      ? reminders.filter((r) => r.status === "DONE").sort((a, b) => (b.completedAtMillis || b.deadlineMillis) - (a.completedAtMillis || a.deadlineMillis))
      : [];

  // Collapse duplicate reminders (e.g. follow-up emails for the same bill/interview) into one clean card.
  const tabReminders = isCategoryTab
    ? mergeDuplicateItems(rawTabReminders)
    : rawTabReminders.map((r) => ({ ...r, mergedCount: 0 }));

  const tabOverdueBilling =
    tab === "billing" ? tabReminders.filter((r) => r.deadlineMillis < weekStart) : [];
  const tabThisWeek = isCategoryTab
    ? tabReminders.filter((r) => r.deadlineMillis >= weekStart && r.deadlineMillis < weekEnd)
    : [];
  const tabLater = isCategoryTab
    ? tabReminders.filter((r) => r.deadlineMillis >= weekEnd)
    : [];

  // Group 1-week schedule chronologically by day for clear day + time planning.
  const groupedWeekByDay: Array<{ ymd: string; items: Array<ReminderDTO & { mergedCount: number }> }> = [];
  if (tabThisWeek.length > 0) {
    const map = new Map<string, Array<ReminderDTO & { mergedCount: number }>>();
    for (const r of tabThisWeek) {
      const ymd = toYmd(r.deadlineMillis);
      const list = map.get(ymd) ?? [];
      list.push(r);
      map.set(ymd, list);
    }
    for (const [ymd, items] of map.entries()) {
      groupedWeekByDay.push({ ymd, items });
    }
  }

  const alternateBucket: { tab: TabKey; label: string; count: number } | null =
    counts.work > 0 && tab !== "work"
      ? { tab: "work", label: "Work", count: counts.work }
      : counts.billing > 0 && tab !== "billing"
        ? { tab: "billing", label: "Billing", count: counts.billing }
        : counts.other > 0 && tab !== "other"
          ? { tab: "other", label: "Other", count: counts.other }
          : null;

  const activeToast = toasts[0] ?? null;
  const extraToastCount = Math.max(0, toasts.length - 1);
  const activeAccountObj =
    accounts.find((a) => a.email.toLowerCase() === activeAccountEmail.toLowerCase()) ??
    accounts.find((a) => a.is_primary) ??
    null;
  const activeDisplayName = activeAccountObj?.display_name || user.displayName || activeAccountEmail;
  const activeInitial = emailInitial(activeDisplayName, activeAccountEmail || user.email);
  const activeAvatarColor = colorIntToHex(activeAccountObj?.color);
  const isViewingPrimary = activeAccountEmail.toLowerCase() === user.email.toLowerCase();

  // Step 2 after basic Google Sign-In: show explicit Gmail permission checkbox before requesting gmail.readonly.
  if (accountsLoaded && accounts.length === 0 && !skipGmailPrompt) {
    return (
      <main className="consent-overlay">
        <section className="consent-card" aria-labelledby="gmail-consent-title">
          <h1 id="gmail-consent-title">Allow MailMind to access Gmail</h1>
          <p>
            Signed in as <strong>{user.email}</strong>. Connect your Gmail so MailMind can find
            your upcoming deadlines, bills, e-bills, deliveries, and bus bookings.
          </p>
          <ul className="consent-list">
            <li>Read-only access only — MailMind never sends, edits, or deletes email.</li>
            <li>Only extracted titles, sender names, due dates, and short deadline lines are saved.</li>
            <li>Full email bodies and OTP codes are never stored.</li>
            <li>You can disconnect or delete all your data anytime.</li>
          </ul>
          <label className="consent-check">
            <input
              type="checkbox"
              checked={gmailConsentChecked}
              onChange={(e) => setGmailConsentChecked(e.target.checked)}
            />
            <span>
              I allow MailMind read-only access to my Gmail messages to detect deadlines and reminders.
            </span>
          </label>
          <div className="consent-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!gmailConsentChecked}
              onClick={() => {
                window.location.href = `/api/auth/google?mode=gmail&hint=${encodeURIComponent(user.email)}`;
              }}
            >
              Continue &amp; Allow Gmail Access
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setSkipGmailPrompt(true)}
            >
              Skip for now
            </button>
          </div>
          <div className="consent-foot">
            <a href="/privacy">Privacy Policy</a> &middot; <a href="/terms">Terms of Service</a> &middot;{" "}
            <button
              type="button"
              style={{ border: "none", background: "transparent", color: "var(--primary)", cursor: "pointer", fontSize: 12 }}
              onClick={() => void signOut()}
            >
              Sign out
            </button>
          </div>
        </section>
      </main>
    );
  }

  function renderReminderCard(r: ReminderDTO & { mergedCount?: number }) {
    const mailUrl = getGmailUrl(r.sourceType, r.sourceId, r.externalId);
    const group = categoryGroupOf(r);
    const daysOverdue =
      r.status === "ACTIVE" && group === "billing"
        ? getBillingDaysOverdue(r.deadlineMillis, now, tzOffset)
        : 0;
    const actionSummary = buildActionSummary(r.taskCategory, r.title, r.sender, r.sourceSentence);
    return (
      <div
        key={r.id}
        id={`reminder-${r.id}`}
        className={`rem-card prio-${daysOverdue > 0 || group === "security" ? "HIGH" : r.priority} ${highlightedId === r.id ? "highlighted" : ""}`}
      >
        <div className="tags">
          {group === "security" ? (
            <span className="tag HIGH">Security Alert</span>
          ) : daysOverdue > 0 ? (
            <span className="tag HIGH">
              Overdue {daysOverdue} day{daysOverdue === 1 ? "" : "s"} · Daily reminder
            </span>
          ) : (
            <span className={`tag ${r.priority}`}>{r.priority}</span>
          )}
          <span className="time-chip">
            {isCategoryTab && daysOverdue === 0 && r.deadlineMillis < weekEnd
              ? fmtTime(r.deadlineMillis)
              : fmtDT(r.deadlineMillis)}
          </span>
          <span className="tag cat">{CAT_LABELS[r.taskCategory] ?? "Important Work"}</span>
          {(r.mergedCount ?? 0) > 0 && (
            <span className="tag src">+{r.mergedCount} merged</span>
          )}
        </div>
        <div className="rem-title">{r.title}</div>
        {actionSummary && <div className="action-summary">{actionSummary}</div>}
        <div className="rem-meta">
          <span>Due: <strong>{fmtDT(r.deadlineMillis)}</strong></span>
          <span>From: {r.sender || r.sourceId}</span>
        </div>
        {r.sourceSentence && <div className="quote">&ldquo;{cleanDisplayText(r.sourceSentence)}&rdquo;</div>}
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
            isMobile ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void openMailViewer(r.sourceType, r.sourceId, r.externalId, r.subject || r.title, r.id)}
              >
                Go to Mail
              </button>
            ) : (
              <>
                <a className="btn btn-primary" href={mailUrl} target="_blank" rel="noopener noreferrer">
                  Go to Mail
                </a>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void openMailViewer(r.sourceType, r.sourceId, r.externalId, r.subject || r.title, r.id)}
                >
                  Preview
                </button>
              </>
            )
          )}
          <button className="btn btn-danger-ghost push" onClick={() => void removeReminder(r.id)}>Remove</button>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">MailMind</div>
        <button className="add-cta" onClick={() => setAddOpen(true)}>+ Set Reminder</button>

        <div className="nav-label">Schedule</div>
        {(["work", "billing", "other"] as CategoryTab[]).map((k) => (
          <button key={k} className={`nav-btn ${tab === k ? "active" : ""}`} onClick={() => setTab(k)}>
            {tabTitle[k]} <span className={`nav-badge ${k === "billing" && counts.billingOverdue > 0 ? "red" : ""}`}>{counts[k]}</span>
          </button>
        ))}

        <div className="nav-label">Alerts &amp; Mail</div>
        <button className={`nav-btn ${tab === "notifications" ? "active" : ""}`} onClick={() => setTab("notifications")}>
          Notifications {unreadCount > 0 && <span className="nav-badge red">{unreadCount}</span>}
        </button>
        <button className="nav-btn" onClick={() => setDrawerOpen(true)}>
          Work Done Chart <span className="nav-badge green">{counts.done}</span>
        </button>
        <button className={`nav-btn ${tab === "done" ? "active" : ""}`} onClick={() => setTab("done")}>
          Completed <span className="nav-badge">{counts.done}</span>
        </button>
        <button className={`nav-btn ${tab === "mail" ? "active" : ""}`} onClick={() => setTab("mail")}>
          All Mail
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
        <button className="nav-btn" onClick={() => void signOut()}>Sign out</button>
        <button className="nav-btn" style={{ color: "var(--high-fg)" }} onClick={() => void deleteAccount()}>Delete account &amp; data</button>
      </aside>

      <div className="main">
        {/* Clean top bar: page title + user initial button replacing More */}
        <header className="topbar">
          <div className="page-title">{tabTitle[tab]}</div>
          <div className="avatar-wrap" ref={avatarWrapRef}>
            <button
              type="button"
              className="avatar-btn"
              style={{
                background: activeAvatarColor,
                borderColor: activeAvatarColor,
                color: "#FFFFFF"
              }}
              aria-label={`Account menu for ${activeDisplayName}`}
              aria-expanded={userMenuOpen}
              onClick={() => setUserMenuOpen((o) => !o)}
            >
              {activeInitial}
            </button>
            {userMenuOpen && (
              <div className="user-menu" role="menu">
                <div className="user-menu-head">
                  <strong>{activeDisplayName}</strong>
                  <span>{activeAccountEmail}{isViewingPrimary ? " · Primary" : ""}</span>
                </div>

                <div className="acct-list">
                  <div className="acct-section-label">Google Accounts</div>
                  {accounts.map((acct) => {
                      const isCurrent = acct.email.toLowerCase() === activeAccountEmail.toLowerCase();
                      const hex = colorIntToHex(acct.color);
                      return (
                        <div
                          key={acct.id}
                          className={`acct-row ${isCurrent ? "active" : ""}`}
                          role="menuitem"
                          onClick={() => void switchAccount(acct)}
                        >
                          <span className="acct-dot" style={{ background: hex }}>
                            {emailInitial(acct.display_name, acct.email)}
                          </span>
                          <div className="acct-info">
                            <strong>{acct.display_name || acct.email}</strong>
                            <span>{acct.email}</span>
                          </div>
                          {acct.needs_reconnect ? (
                            <a
                              className="acct-pill warn"
                              href={`/api/auth/google?mode=link&hint=${encodeURIComponent(acct.email)}`}
                              onClick={(e) => e.stopPropagation()}
                            >
                              Reconnect
                            </a>
                          ) : acct.is_primary ? (
                            <span className="acct-pill">Primary</span>
                          ) : (
                            <button
                              type="button"
                              className="icon-close"
                              aria-label={`Remove ${acct.email}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                void unlinkAccount(acct);
                              }}
                            >
                              &times;
                            </button>
                          )}
                        </div>
                      );
                    })}
                    <button
                      type="button"
                      className="acct-add-link"
                      style={{ border: "none", background: "transparent", width: "100%", textAlign: "left", cursor: "pointer" }}
                      onClick={() => {
                        setUserMenuOpen(false);
                        setAddAccountChecked(false);
                        setAddAccountConsentOpen(true);
                      }}
                    >
                      {accounts.length === 0 ? "+ Connect Gmail" : "+ Add another Google account"}
                    </button>
                </div>

                <div className="menu-sep" />
                <button className="menu-item" onClick={() => { setUserMenuOpen(false); setAddOpen(true); }}>
                  <span>+ Set Reminder</span>
                </button>
                <button className="menu-item" disabled={syncing} onClick={() => { setUserMenuOpen(false); void syncGmail(); }}>
                  <span>{syncing ? "Syncing Gmail…" : "Sync this account"}</span>
                </button>
                <button className="menu-item" onClick={() => { setUserMenuOpen(false); setTab("mail"); }}>
                  <span>All Mail</span>
                </button>
                <div className="menu-sep" />
                <button className="menu-item" onClick={() => { setUserMenuOpen(false); setTab("done"); }}>
                  <span>Completed</span><span>{counts.done}</span>
                </button>
                <button className="menu-item" onClick={() => { setUserMenuOpen(false); setSenderRulesOpen(true); void loadSenderRules(); }}>
                  <span>Sender rules (Mute / Priority)</span><span>{senderRules.length}</span>
                </button>
                <button className="menu-item" onClick={() => { setUserMenuOpen(false); setDrawerOpen(true); }}>
                  <span>Work Done Chart</span>
                </button>
                <div className="menu-sep" />
                <button
                  className="menu-item"
                  onClick={() => {
                    setStatusMsg(
                      aiConfigured
                        ? "Smart AI sorting is enabled on the server (with rule fallback)."
                        : "Smart rule-based sorting is active (noise blocker, security alerts, and dedup). Add GEMINI_API_KEY on Vercel to enable optional AI triage."
                    );
                    setUserMenuOpen(false);
                  }}
                >
                  <span>Smart sorting</span><span>{aiConfigured ? "AI + Rules" : "Rules"}</span>
                </button>
                <button className="menu-item" onClick={() => { if ("Notification" in window) void Notification.requestPermission(); setUserMenuOpen(false); }}>
                  <span>Enable alerts</span>
                </button>
                <button className="menu-item" onClick={() => { setDark((d) => !d); setUserMenuOpen(false); }}>
                  <span>{dark ? "Light mode" : "Dark mode"}</span>
                </button>
                <div className="menu-sep" />
                <button className="menu-item danger" onClick={() => void signOut()}>
                  <span>Sign out</span>
                </button>
                <button className="menu-item danger" onClick={() => { setUserMenuOpen(false); void deleteAccount(); }}>
                  <span>Delete account &amp; data</span>
                </button>
              </div>
            )}
          </div>
        </header>

        <div className="container">
          <div className="stats-grid">
            <div className="stat-card" onClick={() => setTab("work")}><div className="stat-k">Work</div><div className="stat-v">{counts.work}</div></div>
            <div className="stat-card" onClick={() => setTab("billing")}><div className="stat-k">Billing</div><div className={`stat-v ${counts.billingOverdue > 0 ? "red" : ""}`}>{counts.billing}</div></div>
            <div className="stat-card" onClick={() => setTab("other")}><div className="stat-k">Other</div><div className="stat-v">{counts.other}</div></div>
            <div className="stat-card" onClick={() => setDrawerOpen(true)}><div className="stat-k">Work Done</div><div className="stat-v green">{counts.done}</div></div>
          </div>

          {securityAlerts.length > 0 && (
            <section className="security-strip" aria-label="Security Alerts">
              <div className="security-strip-head">
                <span>Security Alerts ({securityAlerts.length})</span>
                <span style={{ fontSize: 11.5, fontWeight: 600 }}>Account warnings · OTPs always skipped</span>
              </div>
              {securityAlerts.slice(0, 3).map((s) => (
                <div key={s.id} className="security-row">
                  <div style={{ flex: 1, minWidth: 180 }}>
                    <div className="security-row-title">{s.title}</div>
                    <div className="security-row-meta">
                      {s.sender} · {fmtDT(s.deadlineMillis)}
                    </div>
                  </div>
                  <div className="sync-banner-actions">
                    {(() => {
                      const secUrl = getGmailUrl(s.sourceType, s.sourceId, s.externalId);
                      if (!secUrl) return null;
                      return isMobile ? (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => void openMailViewer(s.sourceType, s.sourceId, s.externalId, s.subject || s.title, s.id)}
                        >
                          Go to Mail
                        </button>
                      ) : (
                        <>
                          <a className="btn btn-primary btn-sm" href={secUrl} target="_blank" rel="noopener noreferrer">
                            Go to Mail
                          </a>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => void openMailViewer(s.sourceType, s.sourceId, s.externalId, s.subject || s.title, s.id)}
                          >
                            Preview
                          </button>
                        </>
                      );
                    })()}
                    <button
                      type="button"
                      className="btn btn-danger-ghost btn-sm"
                      onClick={() => void removeReminder(s.id)}
                    >
                      I recognize this
                    </button>
                  </div>
                </div>
              ))}
            </section>
          )}

          {isCategoryTab && (
            <div className="week-subtitle">
              <span>
                {tab === "billing"
                  ? "Past 7 days overdue (daily alerts) + upcoming"
                  : `Present & upcoming · This week ${weekRangeLabel}`}
              </span>
              <span>{activeAccountEmail}</span>
            </div>
          )}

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
                  <a
                    className="btn btn-primary"
                    href={`/api/auth/google?mode=link&hint=${encodeURIComponent(activeAccountEmail)}`}
                  >
                    Reconnect
                  </a>
                )}
                {(syncErrorCode === "rate_limited" || syncErrorCode === "app_rate_limited") && syncResume ? (
                  <button className="btn btn-primary" onClick={() => void syncGmail(syncResume)} disabled={syncing}>Continue sync</button>
                ) : (
                  <button className="btn" onClick={() => void syncGmail()} disabled={syncing}>Retry</button>
                )}
              </div>
            </div>
          )}

          {!syncError && (syncing || statusMsg) && (
            <div className="sync-banner">
              <div className="sync-banner-body">
                <span>{statusMsg}</span>
                {syncing && syncProgress && (
                  <div className="sync-progress-track" aria-label="Gmail sync progress">
                    <div
                      className="sync-progress-fill"
                      style={{
                        width:
                          syncProgress.estimated > 0
                            ? `${Math.min(98, Math.max(4, Math.round((syncProgress.scanned / syncProgress.estimated) * 100)))}%`
                            : "20%"
                      }}
                    />
                  </div>
                )}
              </div>
              <div className="sync-banner-actions">
                {syncing && (
                  <button className="btn" onClick={() => { stopSyncRef.current = true; }}>Stop</button>
                )}
                {!syncing && syncResume && (
                  <button className="btn btn-primary" onClick={() => void syncGmail(syncResume)}>Resume</button>
                )}
                {!syncing && !syncResume && (
                  <button className="btn" onClick={() => void syncGmail()}>Sync again</button>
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
                        {m.snippet && <div className="mail-row-snippet">{cleanDisplayText(m.snippet)}</div>}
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
                            <div className="push" style={{ display: "flex", gap: 6 }}>
                              {isMobile ? (
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  onClick={() => void openMailViewer("EMAIL", m.accountEmail, m.externalId, m.subject, m.reminderId ?? undefined)}
                                >
                                  Go to Mail
                                </button>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() => void openMailViewer("EMAIL", m.accountEmail, m.externalId, m.subject, m.reminderId ?? undefined)}
                                  >
                                    Preview
                                  </button>
                                  <a className="btn btn-primary btn-sm" href={mailUrl} target="_blank" rel="noopener noreferrer">
                                    Go to Mail
                                  </a>
                                </>
                              )}
                            </div>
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
                    <h3>No alerts right now</h3>
                    <p>Current-date due mail plus day-before payment, e-bill, delivery, and bus booking alerts appear here automatically.</p>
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
                    const dueYmd = toYmdWithOffset(n.deadlineMillis, tzOffset);
                    const tomorrowYmd = toYmdWithOffset(weekStart + DAY_MS, tzOffset);
                    const isSec = isSecurityAlertText(
                      linked?.taskCategory ?? "IMPORTANT_WORK",
                      n.title,
                      linked?.subject ?? "",
                      linked?.sourceSentence ?? ""
                    );
                    const sub = !isSec && isDayBeforeAlertCandidate(
                      linked?.taskCategory ?? "IMPORTANT_WORK",
                      n.title,
                      linked?.subject ?? "",
                      linked?.sourceSentence ?? ""
                    )
                      ? getBillingSubLabel(n.title, linked?.subject ?? "", linked?.sourceSentence ?? "")
                      : null;
                    const alertBadge = isSec
                      ? "Security Alert"
                      : n.kind === "FOLLOWUP"
                        ? "Completion Check"
                        : dueYmd === tomorrowYmd && sub
                          ? `Tomorrow · ${sub}`
                          : n.deadlineMillis < weekStart && sub
                            ? `${sub} Overdue`
                            : sub
                              ? `Due Today · ${sub}`
                              : "Due Today";
                    return (
                      <div
                        key={n.id}
                        className={`rem-card prio-${n.kind === "FOLLOWUP" || n.deadlineMillis < weekStart ? "HIGH" : dueYmd === tomorrowYmd ? "MEDIUM" : "LOW"} ${n.isRead ? "" : "unread"}`}
                        onClick={() => { if (n.reminderId) setPendingFocusId(n.reminderId); }}
                        style={{ cursor: n.reminderId ? "pointer" : "default" }}
                      >
                        <div className="tags">
                          <span className={`tag ${n.deadlineMillis < weekStart ? "HIGH" : dueYmd === tomorrowYmd ? "MEDIUM" : "cat"}`}>{alertBadge}</span>
                          <span className="tag src">{n.sender || n.sourceType}</span>
                        </div>
                        <div className="rem-title">{n.title}</div>
                        <div className="rem-meta"><span>{n.message}</span></div>
                        <div className="card-actions" onClick={(e) => e.stopPropagation()}>
                          {n.reminderId && (
                            <>
                              <button className="btn btn-wa" onClick={() => void patchReminder(n.reminderId!, "done")}>Yes, Done</button>
                              <button className="btn" onClick={() => void patchReminder(n.reminderId!, "snooze_1h")}>Snooze 1h</button>
                              {mailUrl && linked && (
                                isMobile ? (
                                  <button
                                    type="button"
                                    className="btn btn-primary"
                                    onClick={() => void openMailViewer(linked.sourceType, linked.sourceId, linked.externalId, linked.subject || linked.title, linked.id)}
                                  >
                                    Go to Mail
                                  </button>
                                ) : (
                                  <>
                                    <a className="btn btn-primary" href={mailUrl} target="_blank" rel="noopener noreferrer">
                                      Go to Mail
                                    </a>
                                    <button
                                      type="button"
                                      className="btn"
                                      onClick={() => void openMailViewer(linked.sourceType, linked.sourceId, linked.externalId, linked.subject || linked.title, linked.id)}
                                    >
                                      Preview
                                    </button>
                                  </>
                                )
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
          ) : tabReminders.length === 0 ? (
            <div className="empty">
              <h3>
                {syncing
                  ? "Analyzing your Gmail…"
                  : isCategoryTab
                    ? tab === "billing"
                      ? "No billing due or overdue (last 7 days)"
                      : `No upcoming ${tabTitle[tab].toLowerCase()} deadlines`
                    : `Nothing in ${tabTitle[tab]}`}
              </h3>
              <p>
                {syncing
                  ? tab === "billing"
                    ? "Checking recent bills, renewals, and invoices."
                    : "Scanning Gmail for present and future events and deadlines."
                  : isCategoryTab
                    ? tab === "billing"
                      ? `Showing bills due in the last 7 days (with daily alerts) and upcoming.${alternateBucket ? ` You have ${alternateBucket.count} item${alternateBucket.count === 1 ? "" : "s"} in ${alternateBucket.label}.` : ""}`
                      : `Past events and assessments are skipped automatically.${alternateBucket ? ` You have ${alternateBucket.count} item${alternateBucket.count === 1 ? "" : "s"} in ${alternateBucket.label}.` : ""}`
                    : lastSyncedAt > 0
                      ? `Last synced ${fmtDT(lastSyncedAt)}.`
                      : "Sync your Gmail account or add a reminder manually."}
              </p>
              <div className="empty-actions">
                {alternateBucket && (
                  <button className="btn btn-primary" onClick={() => setTab(alternateBucket.tab)}>
                    View {alternateBucket.label} ({alternateBucket.count})
                  </button>
                )}
                <button className={`btn ${alternateBucket ? "" : "btn-primary"}`} onClick={() => void syncGmail()} disabled={syncing}>
                  {syncing ? "Syncing…" : "Sync Gmail"}
                </button>
                <button className="btn" onClick={() => setAddOpen(true)}>+ Set Reminder</button>
              </div>
            </div>
          ) : isCategoryTab ? (
            <>
              {tabOverdueBilling.length > 0 && (
                <section className="day-group">
                  <div className="day-group-head">
                    <div style={{ color: "var(--high)" }}>Overdue Billing · Last 7 Days</div>
                    <span>{tabOverdueBilling.length} item{tabOverdueBilling.length === 1 ? "" : "s"} · daily alert</span>
                  </div>
                  <div className="cards-grid">
                    {tabOverdueBilling.map(renderReminderCard)}
                  </div>
                </section>
              )}

              {groupedWeekByDay.map((group) => (
                <section key={group.ymd} className="day-group">
                  <div className="day-group-head">
                    <div>{fmtDayHeading(group.ymd, now)}</div>
                    <span>{group.items.length} item{group.items.length === 1 ? "" : "s"}</span>
                  </div>
                  <div className="cards-grid">
                    {group.items.map(renderReminderCard)}
                  </div>
                </section>
              ))}

              {tabLater.length > 0 && (
                <section className="day-group">
                  <div className="day-group-head">
                    <div>Upcoming Later</div>
                    <span>{tabLater.length} item{tabLater.length === 1 ? "" : "s"}</span>
                  </div>
                  <div className="cards-grid">
                    {tabLater.map(renderReminderCard)}
                  </div>
                </section>
              )}
            </>
          ) : (
            <div className="cards-grid">
              {tabReminders.map(renderReminderCard)}
            </div>
          )}
        </div>
      </div>

      {/* Mobile bottom nav: Work | Billing | Other | Alerts | Chart (More removed) */}
      <nav className="bottom-nav">
        <button className={`bnav-btn ${tab === "work" ? "active" : ""}`} onClick={() => setTab("work")}>Work</button>
        <button className={`bnav-btn ${tab === "billing" ? "active" : ""}`} onClick={() => setTab("billing")}>Billing</button>
        <button className={`bnav-btn ${tab === "other" ? "active" : ""}`} onClick={() => setTab("other")}>Other</button>
        <button className={`bnav-btn ${tab === "notifications" ? "active" : ""}`} onClick={() => setTab("notifications")}>Alerts{unreadCount ? ` (${unreadCount})` : ""}</button>
        <button className="bnav-btn" onClick={() => setDrawerOpen(true)}>Chart</button>
      </nav>

      {/* Slide-out Work Done drawer */}
      {drawerOpen && (
        <>
          <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)} />
          <aside className="drawer">
            <div className="drawer-head">
              <div>
                <strong>Work Done</strong>
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  Total completed: {workDone?.allCompletedTotal ?? counts.done}
                </div>
              </div>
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
                        const bw = Math.min(34, slot * 0.56);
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
                              <text x={x + bw / 2} y="143" textAnchor="middle" fontSize="11" fill="var(--text-muted)">{b.label}</text>
                            </g>
                          );
                        });
                      })()}
                    </svg>
                    <div className="chart-legend">
                      <span><i className="legend-dot" style={{ background: "var(--low)" }} />Completed ({workDone.completed})</span>
                      <span><i className="legend-dot" style={{ background: "var(--primary)" }} />Pending ({workDone.pending})</span>
                      <span><i className="legend-dot" style={{ background: "var(--high)" }} />Overdue ({workDone.overdue})</span>
                    </div>
                  </div>
                  {workDone.tasks.length === 0 ? (
                    <div style={{ fontSize: 13, color: "var(--text-muted)", textAlign: "center", padding: "12px 0" }}>
                      No tasks recorded for this period yet. Mark any task Done to see it tracked here.
                    </div>
                  ) : (
                    workDone.tasks.map((t) => (
                      <div key={t.id} className="drawer-task">
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 650, fontSize: 13.5, textDecoration: t.status === "DONE" ? "line-through" : "none" }}>{t.title}</div>
                          <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                            {CAT_LABELS[t.taskCategory] ?? "Task"} · {t.status === "DONE" && t.completedAtMillis ? `Done ${fmtDT(t.completedAtMillis)}` : fmtDT(t.deadlineMillis)}
                          </div>
                        </div>
                        {t.status !== "DONE" ? (
                          <button className="btn btn-wa btn-sm" onClick={() => void patchReminder(t.id, "done")}>Done</button>
                        ) : (
                          <button className="btn btn-sm" onClick={() => void patchReminder(t.id, "reopen")}>Undo</button>
                        )}
                        <button className="btn btn-danger-ghost btn-sm" onClick={() => void removeReminder(t.id)}>Remove</button>
                      </div>
                    ))
                  )}
                </>
              )}
            </div>
          </aside>
        </>
      )}

      {/* Single compact, dismissible heads-up toast + summary count */}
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
                    isMobile && linked ? (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          setToasts((prev) => prev.filter((x) => x.id !== activeToast.id));
                          void openMailViewer(linked.sourceType, linked.sourceId, linked.externalId, linked.subject || linked.title, linked.id);
                        }}
                      >
                        Go to Mail
                      </button>
                    ) : (
                      <a
                        className="btn btn-primary btn-sm"
                        href={mailUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setToasts((prev) => prev.filter((x) => x.id !== activeToast.id))}
                      >
                        Go to Mail
                      </a>
                    )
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

      {/* Instant in-app email reader modal (fetched live, never stored in DB) */}
      {mailDetail && mailDetail.open && (
        <div className="modal-backdrop mail-modal-backdrop" onClick={() => setMailDetail(null)}>
          <div className="mail-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className="mail-modal-head">
              <button
                type="button"
                className="mail-back-btn"
                aria-label="Back to MailMind"
                onClick={() => setMailDetail(null)}
              >
                &larr; Back
              </button>
              <h2>{mailDetail.subject}</h2>
              <button
                type="button"
                className="icon-close"
                aria-label="Close email"
                onClick={() => setMailDetail(null)}
              >
                &times;
              </button>
            </div>
            <div className="mail-modal-meta">
              <span><strong>From:</strong> {mailDetail.sender}</span>
              {mailDetail.to && <span><strong>To:</strong> {mailDetail.to}</span>}
              {mailDetail.receivedAtMillis > 0 && (
                <span>
                  <strong>Date:</strong> {fmtDT(mailDetail.receivedAtMillis)}
                  {mailDetail.messageCount > 1 ? ` · ${mailDetail.messageCount} messages in thread` : ""}
                </span>
              )}
            </div>
            <div className="mail-modal-body html-mode" style={mailDetail.loading || mailDetail.error || !mailDetail.htmlBody || mailViewMode === "text" ? { padding: "18px 20px", overflowY: "auto", background: "var(--surface)" } : undefined}>
              {mailDetail.loading ? (
                "Opening email from Gmail…"
              ) : mailDetail.error ? (
                mailDetail.error
              ) : mailDetail.htmlBody && mailViewMode === "html" ? (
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
              {mailDetail.htmlBody && !mailDetail.loading && !mailDetail.error && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setMailViewMode((m) => (m === "html" ? "text" : "html"))}
                >
                  {mailViewMode === "html" ? "Plain text" : "Styled view"}
                </button>
              )}
              {mailDetail.reminderId && (
                <button
                  type="button"
                  className="btn btn-wa"
                  onClick={() => {
                    const id = mailDetail.reminderId!;
                    setMailDetail(null);
                    void patchReminder(id, "done");
                  }}
                >
                  Mark Done
                </button>
              )}
              {mailDetail.sender && (
                <>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const s = mailDetail.sender;
                      setMailDetail(null);
                      void saveSenderRule(s, "IMPORTANT");
                    }}
                  >
                    Always Important
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger-ghost"
                    onClick={() => {
                      const s = mailDetail.sender;
                      setMailDetail(null);
                      void saveSenderRule(s, "MUTE");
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
              {!isMobile && mailDetail.gmailThreadUrl && mailDetail.gmailThreadUrl !== mailDetail.gmailExactUrl && (
                <a
                  className="btn"
                  href={mailDetail.gmailThreadUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open thread
                </a>
              )}
              <button type="button" className="btn push" onClick={() => setMailDetail(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sender rules manager modal (Mute / Always Important) */}
      {senderRulesOpen && (
        <div className="modal-backdrop" onClick={() => setSenderRulesOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <h2>Sender rules</h2>
              <button type="button" className="icon-close" onClick={() => setSenderRulesOpen(false)}>&times;</button>
            </div>
            <p style={{ fontSize: 13, color: "var(--text-secondary)", marginBottom: 12 }}>
              Open any email via <strong>Go to Mail</strong> to click <strong>Mute sender</strong> (hide noisy senders forever) or <strong>Always Important</strong> (boost priority).
            </p>
            {senderRules.length === 0 ? (
              <div style={{ fontSize: 13, color: "var(--text-muted)", padding: "14px 0", textAlign: "center" }}>
                No custom sender rules yet.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: "50vh", overflowY: "auto" }}>
                {senderRules.map((rule) => (
                  <div key={rule.id} className="rule-row">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 650, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {rule.senderKey}
                      </div>
                      <span className={`tag ${rule.rule === "MUTE" ? "src" : "HIGH"}`}>
                        {rule.rule === "MUTE" ? "Muted" : "Always Important"}
                      </span>
                    </div>
                    <button type="button" className="btn btn-sm" onClick={() => void deleteSenderRule(rule.id)}>
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 14 }}>
              <button type="button" className="btn btn-primary" onClick={() => setSenderRulesOpen(false)}>Done</button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Gmail consent modal when adding another Google account */}
      {addAccountConsentOpen && (
        <div className="modal-backdrop" onClick={() => setAddAccountConsentOpen(false)}>
          <div className="consent-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <h1>Add another Google account</h1>
            <p>
              Each connected Gmail account stays separate — switch accounts anytime from your profile button.
            </p>
            <label className="consent-check">
              <input
                type="checkbox"
                checked={addAccountChecked}
                onChange={(e) => setAddAccountChecked(e.target.checked)}
              />
              <span>
                I allow MailMind read-only access to the selected Gmail account to detect deadlines and reminders.
              </span>
            </label>
            <div className="consent-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={!addAccountChecked}
                onClick={() => {
                  window.location.href = "/api/auth/google?mode=link";
                }}
              >
                Continue &amp; Choose Google Account
              </button>
              <button type="button" className="btn" onClick={() => setAddAccountConsentOpen(false)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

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
                <option value="ASSESSMENT">Work · Assessment</option>
                <option value="INTERVIEW">Work · Interview</option>
                <option value="MEETING">Work · Meeting</option>
                <option value="PAYMENT">Billing · Payment / Renewal</option>
                <option value="IMPORTANT_WORK">Other · Important Task</option>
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
