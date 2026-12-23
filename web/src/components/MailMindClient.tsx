"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DAY_MS,
  extractAmount,
  getCategoryGroup,
  matchesStudentTag,
  mergeDuplicateItems,
  shouldKeepActiveReminder
} from "@/lib/categories";
import { rankTopTasks } from "@/lib/prioritize";
import {
  addDaysToYmd,
  formatYmdInZone,
  getZonedParts,
  startOfDayInZone
} from "@/lib/timezone";
import type {
  NotificationDTO,
  Priority,
  ReminderDTO,
  SessionUser,
  StudentTag,
  TaskCategory
} from "@/lib/types";
import AddReminderModal from "./AddReminderModal";
import CalendarView from "./CalendarView";
import ConnectionsView from "./ConnectionsView";
import {
  cleanDisplayText,
  colorIntToHex,
  detectMobileBrowser,
  DISPLAY_LABELS,
  emailInitial,
  fmtDateOrDateTime,
  fmtLastSynced,
  fmtShortDate,
  fmtWeekdayDate,
  formatGmailLabel,
  getBrowserTimeZone,
  getGmailUrl,
  GMAIL_API_LIBRARY_URL,
  shortAccountLabel,
  SYNC_ERROR_COPY
} from "./format";
import { AddAccountConsentModal, ConsentGate, SenderRulesModal } from "./Modals";
import NotificationsModal, { getActivePushEndpoint } from "./NotificationsModal";
import ReminderDetailPanel from "./ReminderDetailPanel";
import ReminderRow from "./ReminderRow";
import type {
  AccountInfo,
  MailAccountOption,
  MailDetailState,
  MailMessageItem,
  SenderRuleItem
} from "./types_ui";

// Lazy-load heavy chart, analytics, and mail preview bundles only when rendered.
const TodayRightCharts = dynamic(() => import("./TodayRightCharts"), {
  ssr: false,
  loading: () => (
    <div className="today-charts-col">
      <div className="v2-card"><p className="v2-empty-sm">Loading charts…</p></div>
    </div>
  )
});

const InsightsView = dynamic(() => import("./InsightsView"), {
  ssr: false,
  loading: () => (
    <div className="v2-card v2-empty-card">
      <h3>Loading insights…</h3>
      <p className="v2-empty-sm">Preparing charts from your saved data.</p>
    </div>
  )
});

const MailViewerModal = dynamic(() => import("./MailViewerModal"), {
  ssr: false
});

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type MainTab = "today" | "inbox" | "calendar" | "insights" | "connections";
type InboxSubTab = "tasks" | "review" | "bills" | "alerts" | "done" | "mail";

const STUDENT_TAGS: Array<{ key: StudentTag; label: string }> = [
  { key: "ALL", label: "All" },
  { key: "WORK", label: "Work" },
  { key: "STUDY", label: "Study" },
  { key: "APPLICATIONS", label: "Applications" },
  { key: "BILLS", label: "Bills" }
];

const PAGE_SIZE = 20;

function getGreeting(nowMs: number, timeZone: string, name: string): string {
  const hour = getZonedParts(nowMs, timeZone).hour;
  const part = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const first = name.trim().split(/\s+/)[0] || "";
  return first ? `${part}, ${first}` : part;
}

function getSourcePhrase(r: ReminderDTO, primaryEmail: string): string {
  if (r.sourceType === "SMS") return "From SMS notification";
  if (r.sourceType === "MANUAL") return "Added manually";
  const label = shortAccountLabel(r.sourceType, r.sourceId, primaryEmail);
  if (label === "College") return "From college mail";
  if (label === "Personal") return "From personal mail";
  return `From ${label} mail`;
}

export default function MailMindClient({ user }: { user: SessionUser }) {
  const [tab, setTab] = useState<MainTab>("today");
  const [inboxSub, setInboxSub] = useState<InboxSubTab>("tasks");
  const [studentTag, setStudentTag] = useState<StudentTag>("ALL");
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_SIZE);
  const [timeZone, setTimeZone] = useState<string>(() =>
    user.timezone && user.timezone !== "UTC" ? user.timezone : getBrowserTimeZone()
  );

  const [reminders, setReminders] = useState<ReminderDTO[]>([]);
  const [remindersLoaded, setRemindersLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<NotificationDTO[]>([]);
  const [toasts, setToasts] = useState<NotificationDTO[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState<{ scanned: number; estimated: number; added: number } | null>(null);
  const [accounts, setAccounts] = useState<AccountInfo[]>([]);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [skipGmailPrompt, setSkipGmailPrompt] = useState(false);
  const [addAccountConsentOpen, setAddAccountConsentOpen] = useState(false);
  const [activeAccountEmail, setActiveAccountEmail] = useState<string>(user.email);
  const [senderRulesOpen, setSenderRulesOpen] = useState(false);
  const [notifSettingsOpen, setNotifSettingsOpen] = useState(false);
  const [senderRules, setSenderRules] = useState<SenderRuleItem[]>([]);
  const [muteSuggestion, setMuteSuggestion] = useState<{ senderKey: string; senderDisplay: string; count: number } | null>(null);
  const [undoDismiss, setUndoDismiss] = useState<{ id: number; title: string } | null>(null);
  const [aiConfigured, setAiConfigured] = useState<boolean>(false);
  const [aiConsent, setAiConsent] = useState<boolean>(false);
  const [aiSuggestionMap, setAiSuggestionMap] = useState<Record<number, string>>({});
  const [statusMsg, setStatusMsg] = useState("");
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncErrorCode, setSyncErrorCode] = useState<string | null>(null);
  const [needsReconnect, setNeedsReconnect] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState(0);
  const [highlightedId, setHighlightedId] = useState<number | null>(null);
  const [pendingFocusId, setPendingFocusId] = useState<number | null>(null);
  const [selectedReminderId, setSelectedReminderId] = useState<number | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [dark, setDark] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState<{ buildId: string; version: string } | null>(null);
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);
  const [appVersionLabel, setAppVersionLabel] = useState("");
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateStatusText, setUpdateStatusText] = useState("");
  const [androidDownloadUrl, setAndroidDownloadUrl] = useState("");
  const [androidVersionName, setAndroidVersionName] = useState("");
  const [whatsNewModal, setWhatsNewModal] = useState<{ label: string; highlights: string[] } | null>(null);
  const initialBuildIdRef = useRef<string | null>(null);
  const notifiedBuildRef = useRef<string | null>(null);
  const swRegRef = useRef<ServiceWorkerRegistration | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Live All Mail state (loaded lazily when Inbox -> All mail opens)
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
  const [syncResume, setSyncResume] = useState<{ accountIndex: number; pageToken: string | null } | null>(null);

  const autoSyncedRef = useRef(false);
  const stopSyncRef = useRef(false);
  const syncRunningRef = useRef(false);

  const loadAll = useCallback(async (overrideAccount?: string) => {
    const acct = (overrideAccount ?? activeAccountEmail).trim();
    const browserTz = getBrowserTimeZone();
    const tzOffset = new Date().getTimezoneOffset();
    const common = `tzOffset=${tzOffset}&timezone=${encodeURIComponent(browserTz)}${acct ? `&account=${encodeURIComponent(acct)}` : ""}`;
    try {
      const [rRes, nRes] = await Promise.all([
        fetch(`/api/reminders?${common}`, { cache: "no-store" }),
        fetch(`/api/notifications?${common}`, { cache: "no-store" })
      ]);
      if (rRes.ok) {
        const data = (await rRes.json()) as { reminders: ReminderDTO[]; timeZone?: string };
        setReminders(data.reminders);
        if (data.timeZone) setTimeZone(data.timeZone);
        setLoadError(null);
      } else {
        setLoadError("Could not load saved reminders. Check your connection and retry.");
      }
      if (nRes.ok) {
        const data = (await nRes.json()) as { notifications: NotificationDTO[] };
        setNotifications(data.notifications);
      }
    } catch {
      setLoadError("Could not load saved reminders. Check your connection and retry.");
    } finally {
      setRemindersLoaded(true);
    }
  }, [activeAccountEmail]);

  const loadSenderRules = useCallback(async () => {
    try {
      const res = await fetch("/api/senders", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { rules?: SenderRuleItem[] };
      setSenderRules(data.rules ?? []);
    } catch {
      // Transient fetch failure ignored.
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
        setMuteSuggestion(null);
        setStatusMsg(
          rule === "MUTE"
            ? `Muted "${senderValue}" — future mail from this sender will be skipped.`
            : `Marked "${senderValue}" as always important.`
        );
        await Promise.all([loadSenderRules(), loadAll()]);
      }
    },
    [loadSenderRules, loadAll]
  );

  const deleteSenderRule = useCallback(
    async (id: number) => {
      const res = await fetch(`/api/senders?id=${encodeURIComponent(String(id))}`, { method: "DELETE" });
      if (res.ok) await loadSenderRules();
    },
    [loadSenderRules]
  );

  const loadAccounts = useCallback(async (): Promise<AccountInfo[]> => {
    try {
      const meRes = await fetch("/api/auth/me", { cache: "no-store" });
      if (!meRes.ok) return [];
      const meData = (await meRes.json()) as {
        user?: { timezone?: string; aiConsent?: boolean };
        accounts?: AccountInfo[];
      };
      if (meData.user?.timezone && meData.user.timezone !== "UTC") {
        setTimeZone(meData.user.timezone);
      }
      if (typeof meData.user?.aiConsent === "boolean") {
        setAiConsent(meData.user.aiConsent);
      }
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
    try {
      const res = await fetch("/api/alerts/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tzOffset: new Date().getTimezoneOffset(),
          timezone: getBrowserTimeZone(),
          account: acct || undefined
        })
      });
      if (!res.ok) return;
      const data = (await res.json()) as { triggered: NotificationDTO[] };
      if (data.triggered.length > 0) {
        setToasts((prev) => {
          const seen = new Set(prev.map((x) => x.id));
          return [...data.triggered.filter((x) => !seen.has(x.id)), ...prev].slice(0, 20);
        });
        setNotifications((prev) => {
          const seen = new Set(prev.map((x) => x.id));
          return [...data.triggered.filter((x) => !seen.has(x.id)), ...prev];
        });
        let browserNotifsAllowed = true;
        try {
          browserNotifsAllowed = window.localStorage.getItem("mailmind_notifications_enabled") !== "0";
        } catch {
          browserNotifsAllowed = true;
        }
        if (browserNotifsAllowed && typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
          for (const n of data.triggered) {
            const titleText = `MailMind · ${n.title}`;
            const opts = {
              body: n.message,
              icon: "/icon-192.png",
              badge: "/badge-96.png",
              tag: `mailmind-${n.id}`,
              data: { reminderId: n.reminderId }
            };
            if ("serviceWorker" in navigator) {
              navigator.serviceWorker.ready
                .then((reg) => reg.showNotification(titleText, opts))
                .catch(() => undefined);
            } else {
              try {
                const notif = new Notification(titleText, { body: n.message, icon: "/icon-192.png" });
                notif.onclick = () => {
                  window.focus();
                  if (n.reminderId) setPendingFocusId(n.reminderId);
                  notif.close();
                };
              } catch {
                // Mobile browsers require ServiceWorkerRegistration.showNotification.
              }
            }
          }
        }
      }
    } catch {
      // Ignore background alert poll errors.
    }
  }, [activeAccountEmail]);

  const openMailViewer = useCallback(
    async (sourceType: string, sourceId: string, externalId: string, fallbackTitle: string, reminderId?: number) => {
      const fallbackUrl = getGmailUrl(sourceType, sourceId, externalId);
      if (sourceType !== "EMAIL" || !fallbackUrl) return;
      setMailDetail({
        open: true,
        loading: true,
        error: null,
        accountEmail: sourceId.trim(),
        threadId: null,
        rfc822MessageId: null,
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
          accountEmail?: string;
          errorCode?: string;
          mail?: {
            threadId?: string;
            rfc822MessageId?: string;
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
            accountEmail: data.accountEmail || sourceId.trim(),
            threadId: data.mail.threadId ?? null,
            rfc822MessageId: data.mail.rfc822MessageId ?? null,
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
        } else {
          const msg =
            data.errorCode === "not_found"
              ? "This email is no longer in Gmail (it may have been deleted). Your saved deadline line is still kept."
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
          setMailError(SYNC_ERROR_COPY[d.errorCode ?? "sync_failed"] ?? SYNC_ERROR_COPY.sync_failed);
        }
      } catch {
        setMailError(SYNC_ERROR_COPY.sync_failed);
      } finally {
        setMailLoading(false);
      }
    },
    [mailQuery, mailIncludeAll, mailAccountId]
  );

  const syncGmail = useCallback(
    async (
      resume?: { accountIndex: number; pageToken: string | null },
      targetEmail?: string,
      repairExisting = false
    ) => {
      if (syncRunningRef.current) return;
      syncRunningRef.current = true;
      stopSyncRef.current = false;
      setSyncing(true);
      setSyncError(null);
      setSyncErrorCode(null);
      setSyncResume(null);
      const browserTz = getBrowserTimeZone();
      const scopedEmail = (targetEmail ?? activeAccountEmail).trim();
      let totalScanned = 0;
      let totalAdded = 0;
      let totalUpdated = 0;
      let totalDateChanges = 0;
      let estimatedTotal = 0;
      let accountIndex = resume?.accountIndex ?? 0;
      let pageToken: string | null = resume?.pageToken ?? null;
      let pendingHistoryId: string | null = null;
      let hasMore = true;
      let hitPageCap = false;
      let batches = 0;
      let consecutiveRetries = 0;
      const MAX_CONSECUTIVE_RETRIES = 5;
      const MAX_AUTO_PAGES = repairExisting ? 20 : 8; // Cap default scan to ~200 recent mails (~25s).

      const sleepWithCancel = async (ms: number, onTick?: (secondsLeft: number) => void) => {
        const end = Date.now() + ms;
        while (Date.now() < end && !stopSyncRef.current) {
          if (onTick) onTick(Math.max(1, Math.ceil((end - Date.now()) / 1000)));
          await new Promise((resolve) => setTimeout(resolve, Math.min(1000, Math.max(50, end - Date.now()))));
        }
      };

      setSyncProgress({ scanned: 0, estimated: 0, added: 0 });
      setStatusMsg(repairExisting ? "Repairing times & re-checking mail…" : "Checking Gmail for deadlines…");
      try {
        while (hasMore && !stopSyncRef.current) {
          if (batches > 0 && consecutiveRetries === 0) {
            await sleepWithCancel(900);
            if (stopSyncRef.current) break;
          }

          let res: Response;
          let d: {
            ok?: boolean;
            scanned?: number;
            matched?: number;
            added?: number;
            updated?: number;
            dateChanges?: number;
            estimatedTotal?: number;
            hasMore?: boolean;
            nextPageToken?: string | null;
            pendingHistoryId?: string | null;
            nextAccountIndex?: number;
            errorCode?: string | null;
            retryAfterSeconds?: number;
            timeZone?: string;
            incremental?: boolean;
          };

          try {
            res = await fetch("/api/sync", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                accountIndex,
                pageToken,
                pendingHistoryId,
                pageSize: 25,
                tzOffset: new Date().getTimezoneOffset(),
                timezone: browserTz,
                accountEmail: scopedEmail || undefined,
                repairExisting
              })
            });
            d = (await res.json()) as typeof d;
          } catch {
            consecutiveRetries++;
            if (consecutiveRetries > MAX_CONSECUTIVE_RETRIES) {
              setSyncResume({ accountIndex, pageToken });
              setSyncErrorCode("sync_failed");
              setSyncError(`Connection interrupted after ${totalScanned} emails. Tap Retry to resume.`);
              setStatusMsg("");
              return;
            }
            const waitSec = Math.min(5 * consecutiveRetries, 30);
            await sleepWithCancel(waitSec * 1000, (left) => {
              setStatusMsg(`Network hiccup · retrying in ${left}s (${totalScanned} checked)`);
            });
            continue;
          }

          if (!res.ok || d.ok === false || d.errorCode === "rate_limited" || d.errorCode === "app_rate_limited") {
            const code = d.errorCode ?? "sync_failed";
            if (code === "rate_limited" || code === "app_rate_limited") {
              consecutiveRetries++;
              if (consecutiveRetries > MAX_CONSECUTIVE_RETRIES) {
                setSyncResume({
                  accountIndex: d.nextAccountIndex ?? accountIndex,
                  pageToken: d.nextPageToken ?? pageToken
                });
                setSyncErrorCode(code);
                setSyncError(`Gmail is throttling after ${totalScanned} emails. Try again in a minute.`);
                setStatusMsg("");
                await loadAll();
                return;
              }
              accountIndex = d.nextAccountIndex ?? accountIndex;
              pageToken = d.nextPageToken ?? pageToken;
              const waitSec = Math.min(
                d.retryAfterSeconds ? Number(d.retryAfterSeconds) + 2 : 15 * consecutiveRetries,
                60
              );
              await sleepWithCancel(waitSec * 1000, (left) => {
                setStatusMsg(`Brief Gmail pause · resuming in ${left}s (${totalScanned} checked)`);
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
          totalAdded += d.added ?? 0;
          totalUpdated += d.updated ?? 0;
          totalDateChanges += d.dateChanges ?? 0;
          if (d.timeZone) setTimeZone(d.timeZone);
          if ((d.estimatedTotal ?? 0) > estimatedTotal) estimatedTotal = d.estimatedTotal ?? 0;
          hasMore = Boolean(d.hasMore);
          pageToken = d.nextPageToken ?? null;
          pendingHistoryId = d.pendingHistoryId ?? null;
          accountIndex = d.nextAccountIndex ?? accountIndex + 1;
          setNeedsReconnect(false);
          if (!hasMore) setLastSyncedAt(Date.now());
          setSyncProgress({ scanned: totalScanned, estimated: estimatedTotal, added: totalAdded });

          if (hasMore && batches >= MAX_AUTO_PAGES && !repairExisting) {
            hitPageCap = true;
            setSyncResume({ accountIndex, pageToken });
            setStatusMsg(`Synced ${totalScanned} recent emails (${totalAdded} new). Tap Resume for older mail.`);
            hasMore = false;
          } else {
            const estLabel = estimatedTotal > totalScanned ? ` / ~${estimatedTotal}` : "";
            setStatusMsg(
              hasMore
                ? `Scanning mail… ${totalScanned}${estLabel} checked · ${totalAdded} new`
                : totalAdded > 0 || totalUpdated > 0
                  ? `${d.incremental ? "Fast sync: " : "Synced "}${totalScanned} emails · ${totalAdded} new${totalUpdated ? `, ${totalUpdated} updated` : ""}${totalDateChanges ? `, ${totalDateChanges} date change${totalDateChanges === 1 ? "" : "s"}` : ""}`
                  : `${d.incremental ? "Fast sync: " : "Synced "}${totalScanned} emails · everything is up to date`
            );
          }
          if ((d.added ?? 0) > 0 || (d.updated ?? 0) > 0 || batches === 1) {
            await loadAll();
          }
        }

        if (stopSyncRef.current && hasMore) {
          setSyncResume({ accountIndex, pageToken });
          setStatusMsg(`Paused after ${totalScanned} emails. Tap Resume anytime.`);
        } else if (!hitPageCap) {
          setSyncResume(null);
        }
        await loadAll(scopedEmail || undefined);
        await checkAlerts();
      } finally {
        syncRunningRef.current = false;
        setSyncing(false);
      }
    },
    [loadAll, checkAlerts, activeAccountEmail]
  );

  const switchAccount = useCallback(
    async (acct: AccountInfo) => {
      setActiveAccountEmail(acct.email);
      setMailAccountId(acct.id);
      setMailItems([]);
      setMailNextToken(null);
      setMailLoadedOnce(false);
      setStatusMsg("");
      setSyncError(null);
      setNeedsReconnect(Boolean(acct.needs_reconnect));
      await loadAll(acct.email);
      if (tab === "inbox" && inboxSub === "mail") {
        void loadMail({ reset: true, accountId: acct.id });
      }
    },
    [loadAll, tab, inboxSub, loadMail]
  );

  const unlinkAccount = useCallback(
    async (acct: AccountInfo) => {
      if (!window.confirm(`Remove ${acct.email}? Its Google token will be revoked and only its reminders will be deleted.`)) return;
      const res = await fetch(`/api/accounts/${acct.id}`, { method: "DELETE" });
      if (!res.ok) {
        setSyncError("Could not remove that linked account right now.");
        return;
      }
      const updated = await loadAccounts();
      if (activeAccountEmail.toLowerCase() === acct.email.toLowerCase()) {
        const primary = updated.find((a) => a.is_primary) ?? updated[0];
        if (primary) await switchAccount(primary);
        else {
          setActiveAccountEmail(user.email);
          await loadAll(user.email);
        }
      }
    },
    [loadAccounts, activeAccountEmail, switchAccount, loadAll, user.email]
  );

  // Initial load: show saved tasks first, then sync in background only when needed.
  useEffect(() => {
    const standalone =
      typeof window !== "undefined" &&
      (window.matchMedia?.("(display-mode: standalone)")?.matches ||
        Boolean((navigator as { standalone?: boolean }).standalone));
    setIsStandalone(Boolean(standalone));

    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setInstallPrompt(null);
      setIsStandalone(true);
      setUpdateStatusText("MailMind is installed on your Home Screen.");
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onAppInstalled);

    let swReg: ServiceWorkerRegistration | null = null;
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js")
        .then((reg) => {
          swReg = reg;
          swRegRef.current = reg;
          if (reg.waiting) {
            setWaitingWorker(reg.waiting);
            setUpdateAvailable((prev) => prev ?? { buildId: "sw-update", version: "new" });
          }
          reg.addEventListener("updatefound", () => {
            const installing = reg.installing;
            if (!installing) return;
            installing.addEventListener("statechange", () => {
              if (installing.state === "installed" && navigator.serviceWorker.controller) {
                setWaitingWorker(installing);
                setUpdateAvailable((prev) => prev ?? { buildId: "sw-update", version: "new" });
              }
            });
          });
        })
        .catch(() => undefined);
    }

    const notifyWebUpdate = (nextBuildId: string, nextVersion: string) => {
      setUpdateAvailable({ buildId: nextBuildId, version: nextVersion });
      let allowed = true;
      try {
        allowed = window.localStorage.getItem("mailmind_notifications_enabled") !== "0";
      } catch {
        allowed = true;
      }
      if (
        allowed &&
        notifiedBuildRef.current !== nextBuildId &&
        typeof window !== "undefined" &&
        "Notification" in window &&
        Notification.permission === "granted"
      ) {
        notifiedBuildRef.current = nextBuildId;
        const title = "MailMind update available";
        const opts = {
          body: "A new version of MailMind is ready. Tap to update.",
          icon: "/icon-192.png",
          badge: "/badge-96.png",
          tag: "mailmind-app-update",
          data: { kind: "app_update", url: "/" }
        };
        if ("serviceWorker" in navigator) {
          navigator.serviceWorker.ready
            .then((reg) => reg.showNotification(title, opts))
            .catch(() => undefined);
        }
      }
    };

    const clientBuildId = (process.env.NEXT_PUBLIC_BUILD_ID || "").trim();

    const checkAppVersion = async () => {
      try {
        if (swReg) await swReg.update().catch(() => undefined);
        const res = await fetch("/api/version", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as {
          version?: string;
          buildId?: string;
          webHighlights?: string[];
          android?: { downloadUrl?: string; latestVersionName?: string };
        };
        const incoming = (data.buildId || "").trim();
        const label = `v${data.version || "1.0.0"}`;
        setAppVersionLabel(label);

        if (data.android?.downloadUrl?.startsWith("https://")) {
          setAndroidDownloadUrl(data.android.downloadUrl);
          setAndroidVersionName(data.android.latestVersionName || "");
        }
        if (!incoming) return;

        // Track the live build on first check so even without NEXT_PUBLIC_BUILD_ID we catch subsequent deploys.
        if (!initialBuildIdRef.current) {
          initialBuildIdRef.current = clientBuildId || incoming;
        }

        const isOutdated =
          (Boolean(clientBuildId) && incoming !== clientBuildId) ||
          (Boolean(initialBuildIdRef.current) && incoming !== initialBuildIdRef.current);

        if (isOutdated) {
          notifyWebUpdate(incoming, data.version || "new");
          return;
        }

        // User is on the latest build: show "What's New" once if upgraded since last seen.
        try {
          const seenKey = "mailmind_last_seen_build";
          const lastSeen = window.localStorage.getItem(seenKey);
          if (!lastSeen) {
            window.localStorage.setItem(seenKey, incoming);
          } else if (lastSeen !== incoming) {
            window.localStorage.setItem(seenKey, incoming);
            setWhatsNewModal({
              label,
              highlights: Array.isArray(data.webHighlights) && data.webHighlights.length > 0
                ? data.webHighlights
                : ["Bug fixes, performance improvements, and updated sync reliability."]
            });
          }
        } catch {
          // Ignore localStorage access errors.
        }
      } catch {
        // Ignore offline/transient version check errors.
      }
    };
    void checkAppVersion();
    // Lightweight 200-byte check every 2 minutes + whenever the user returns to the app.
    const versionTimer = setInterval(() => void checkAppVersion(), 2 * 60_000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") void checkAppVersion();
    };
    const onFocus = () => void checkAppVersion();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    try {
      const savedTheme = window.localStorage.getItem("mailmind_theme");
      if (savedTheme === "dark") setDark(true);
    } catch {
      // Ignore storage access errors.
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
      } else if (msg?.type === "PUSH_SUBSCRIPTION_CHANGED") {
        setNotifSettingsOpen(true);
      }
    };
    if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", onSwMessage);

    // Paint saved reminders first.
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
          if (primary.needs_reconnect) {
            setNeedsReconnect(true);
          } else {
            // Paint saved tasks immediately, then run a quiet incremental delta sync for new mail automatically.
            const latest = Number(primary.last_sync_millis || 0);
            setLastSyncedAt(latest);
            await syncGmail(undefined, primary.email);
          }
        }
      })();
    }

    // Only poll every 30s when Web Push is NOT active on this device.
    let cancelled = false;
    void getActivePushEndpoint().then((ep) => {
      if (cancelled || ep) return;
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      pollTimerRef.current = setInterval(() => void checkAlerts(), 30_000);
    });

    return () => {
      cancelled = true;
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      clearInterval(versionTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onAppInstalled);
      if ("serviceWorker" in navigator) navigator.serviceWorker.removeEventListener("message", onSwMessage);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!pendingFocusId || reminders.length === 0) return;
    const match = reminders.find((r) => r.id === pendingFocusId);
    if (!match) return;
    if (match.needsReview) {
      setTab("inbox");
      setInboxSub("review");
    } else if (match.status === "DONE") {
      setTab("inbox");
      setInboxSub("done");
    } else {
      setTab("today");
    }
    setSelectedReminderId(match.id);
    setHighlightedId(match.id);
    setPendingFocusId(null);
    setTimeout(() => {
      document.getElementById(`reminder-${match.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
    const clearTimer = setTimeout(() => setHighlightedId((cur) => (cur === match.id ? null : cur)), 5000);
    return () => clearTimeout(clearTimer);
  }, [pendingFocusId, reminders]);

  useEffect(() => {
    if (tab === "inbox" && inboxSub === "mail" && !mailLoadedOnce && !mailLoading) {
      void loadMail({ reset: true });
    }
  }, [tab, inboxSub, mailLoadedOnce, mailLoading, loadMail]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [inboxSub, studentTag]);

  useEffect(() => {
    if (dark) document.documentElement.setAttribute("data-theme", "dark");
    else document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
    try {
      window.localStorage.setItem("mailmind_theme", dark ? "dark" : "light");
    } catch {
      // Ignore storage access errors.
    }
    const themeHex = dark ? "#0B1412" : "#F2F6F4";
    const metas = document.querySelectorAll('meta[name="theme-color"]');
    if (metas.length > 0) metas.forEach((m) => m.setAttribute("content", themeHex));
  }, [dark]);

  useEffect(() => {
    const update = () => setIsMobile(detectMobileBrowser());
    update();
    const mq =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(max-width: 760px) and (pointer: coarse)")
        : null;
    if (mq?.addEventListener) {
      mq.addEventListener("change", update);
      return () => mq.removeEventListener("change", update);
    }
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  async function patchReminder(
    id: number,
    action: "done" | "snooze_1h" | "reopen" | "confirm_task" | "mark_correct" | "not_deadline" | "not_important"
  ) {
    const targetTitle = reminders.find((r) => r.id === id)?.title ?? "item";
    const res = await fetch(`/api/reminders/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action })
    });
    if (!res.ok) return;
    if (action === "not_deadline" || action === "not_important") {
      const data = (await res.json()) as {
        senderKey?: string;
        senderDisplay?: string;
        rejectCount?: number;
        suggestMute?: boolean;
      };
      setUndoDismiss({ id, title: targetTitle });
      if (data.suggestMute && data.senderKey) {
        setMuteSuggestion({
          senderKey: data.senderKey,
          senderDisplay: data.senderDisplay || data.senderKey,
          count: data.rejectCount ?? 2
        });
      }
      await loadSenderRules();
    } else if (action === "reopen" && undoDismiss?.id === id) {
      setUndoDismiss(null);
    } else if (action === "mark_correct") {
      setStatusMsg("Saved feedback: marked as correct.");
    }
    setToasts((prev) => prev.filter((t) => t.reminderId !== id));
    await loadAll();
  }

  async function cleanupNoise() {
    setStatusMsg("Cleaning up non-work / newsletter items…");
    const res = await fetch("/api/reminders/cleanup", { method: "POST" });
    if (res.ok) {
      const d = (await res.json()) as { dismissed?: number; movedToReview?: number; reclassified?: number };
      setStatusMsg(
        `Cleaned up: ${d.dismissed ?? 0} removed as noise, ${d.movedToReview ?? 0} moved to Needs review, ${d.reclassified ?? 0} re-categorized.`
      );
      await loadAll();
    } else {
      setStatusMsg("Could not run cleanup right now.");
    }
  }

  async function saveReminderDate(id: number, deadlineMillis: number, hasTime: boolean) {
    const res = await fetch(`/api/reminders/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "edit", deadlineMillis, hasTime })
    });
    if (res.ok) {
      setStatusMsg("Deadline updated.");
      await loadAll();
    }
  }

  async function removeReminder(id: number) {
    const res = await fetch(`/api/reminders/${id}`, { method: "DELETE" });
    if (!res.ok) return;
    setToasts((prev) => prev.filter((t) => t.reminderId !== id));
    if (selectedReminderId === id) setSelectedReminderId(null);
    await loadAll();
  }

  async function markAllRead() {
    await fetch("/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "mark_all_read" })
    });
    await loadAll();
  }

  async function saveManualReminder(payload: {
    title: string;
    sender: string;
    taskCategory: TaskCategory | "AUTO";
    priority: Priority;
    sourceSentence: string;
    deadlineMillis: number;
    hasTime: boolean;
  }) {
    await fetch("/api/reminders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        sourceType: "MANUAL",
        morningReminderEnabled: true,
        followupCheckEnabled: true
      })
    });
    await loadAll();
  }

  async function runOptionalAiTriage(item: ReminderDTO, grantConsent = false) {
    const res = await fetch("/api/ai/triage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sender: item.sender,
        subject: item.subject || item.title,
        snippet: item.sourceSentence,
        consent: grantConsent ? true : aiConsent
      })
    });
    if (res.ok) {
      if (grantConsent) setAiConsent(true);
      const data = (await res.json()) as { result?: { is_actionable?: boolean; category?: string; action_summary?: string } };
      if (data.result) {
        setAiSuggestionMap((prev) => ({
          ...prev,
          [item.id]: data.result!.is_actionable
            ? `AI: Likely task (${data.result!.category})${data.result!.action_summary ? ` — ${data.result!.action_summary}` : ""}`
            : `AI: Looks like noise (${data.result!.category})`
        }));
      }
    }
  }

  async function signOut() {
    const endpoint = await getActivePushEndpoint();
    await fetch("/api/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: endpoint ?? undefined })
    });
    if (endpoint && "serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) await sub.unsubscribe().catch(() => false);
    }
    window.location.href = "/";
  }

  async function deleteAccount() {
    if (!window.confirm("Disconnect Google, revoke MailMind's access, and permanently delete all your saved reminders and notifications?")) return;
    const res = await fetch("/api/account", { method: "DELETE" });
    if (res.ok) window.location.href = "/";
    else setSyncError("Could not delete account data right now.");
  }

  const now = Date.now();
  const tzOffset = new Date().getTimezoneOffset();
  const todayStart = startOfDayInZone(now, timeZone);
  const todayYmd = formatYmdInZone(now, timeZone);
  const weekEnd = todayStart + 7 * DAY_MS;

  const reviewItems = useMemo(
    () => reminders.filter((r) => r.status === "ACTIVE" && r.needsReview).sort((a, b) => a.deadlineMillis - b.deadlineMillis),
    [reminders]
  );

  const confirmedActive = useMemo(
    () =>
      reminders.filter(
        (r) =>
          r.status === "ACTIVE" &&
          !r.needsReview &&
          shouldKeepActiveReminder(
            getCategoryGroup(r.taskCategory, r.title, r.subject, r.sourceSentence),
            r.deadlineMillis,
            now,
            tzOffset,
            timeZone
          )
      ),
    [reminders, now, tzOffset, timeZone]
  );

  const nonSecurityActive = useMemo(
    () =>
      mergeDuplicateItems(
        confirmedActive.filter((r) => getCategoryGroup(r.taskCategory, r.title, r.subject, r.sourceSentence) !== "security")
      ),
    [confirmedActive]
  );

  const filteredActive = useMemo(
    () => (studentTag === "ALL" ? nonSecurityActive : nonSecurityActive.filter((r) => matchesStudentTag(r, studentTag))),
    [nonSecurityActive, studentTag]
  );

  const overdueList = useMemo(
    () =>
      filteredActive
        .filter((r) => r.deadlineMillis < todayStart || (r.hasTime && r.deadlineMillis < now))
        .sort((a, b) => a.deadlineMillis - b.deadlineMillis),
    [filteredActive, todayStart, now]
  );

  const dueTodayList = useMemo(
    () =>
      filteredActive
        .filter((r) => !overdueList.some((o) => o.id === r.id) && formatYmdInZone(r.deadlineMillis, timeZone) === todayYmd)
        .sort((a, b) => a.deadlineMillis - b.deadlineMillis),
    [filteredActive, overdueList, timeZone, todayYmd]
  );

  const billsList = useMemo(
    () =>
      nonSecurityActive
        .filter((r) => getCategoryGroup(r.taskCategory, r.title, r.subject, r.sourceSentence) === "billing")
        .sort((a, b) => a.deadlineMillis - b.deadlineMillis),
    [nonSecurityActive]
  );

  const doneList = useMemo(
    () =>
      reminders
        .filter((r) => r.status === "DONE")
        .sort((a, b) => (b.completedAtMillis || b.deadlineMillis) - (a.completedAtMillis || a.deadlineMillis)),
    [reminders]
  );

  const topThree = useMemo(() => rankTopTasks(nonSecurityActive, now, timeZone, 3), [nonSecurityActive, now, timeZone]);
  const topIds = useMemo(() => new Set(topThree.map((t) => t.reminder.id)), [topThree]);
  const comingUp = useMemo(
    () =>
      nonSecurityActive
        .filter((r) => !topIds.has(r.id) && !r.isCancelled)
        .sort((a, b) => a.deadlineMillis - b.deadlineMillis)
        .slice(0, 5),
    [nonSecurityActive, topIds]
  );

  // Real data for Today right-column mini charts (zero fake numbers).
  const { typeData, weekBars, completedThisWeek } = useMemo(() => {
    const activeNonCancel = reminders.filter((r) => r.status !== "DISMISSED" && !r.needsReview && !r.isCancelled);
    let workCount = 0;
    let billingCount = 0;
    let otherCount = 0;
    for (const r of activeNonCancel) {
      const grp = getCategoryGroup(r.taskCategory, r.title, r.subject, r.sourceSentence);
      if (grp === "work") workCount++;
      else if (grp === "billing") billingCount++;
      else otherCount++;
    }
    const total = workCount + billingCount + otherCount;
    const pct = (n: number) => (total === 0 ? 0 : Math.round((n / total) * 100));
    const tData = [
      { key: "work", name: "Work", value: workCount, pct: pct(workCount) },
      { key: "billing", name: "Billing", value: billingCount, pct: pct(billingCount) },
      { key: "other", name: "Other", value: otherCount, pct: pct(otherCount) }
    ];

    const parts = getZonedParts(now, timeZone);
    const diffFromMon = (parts.weekday + 6) % 7;
    const monYmd = addDaysToYmd(parts.year, parts.month, parts.day, -diffFromMon);
    const monStart = startOfDayInZone(Date.UTC(monYmd.year, monYmd.month - 1, monYmd.day, 12, 0, 0), timeZone);
    const dayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const bars = dayNames.map((day, idx) => {
      const dStart = monStart + idx * DAY_MS;
      const dEnd = dStart + DAY_MS;
      const count = reminders.filter(
        (r) => r.status === "DONE" && r.completedAtMillis >= dStart && r.completedAtMillis < dEnd
      ).length;
      return { day, count };
    });
    return {
      typeData: tData,
      weekBars: bars,
      completedThisWeek: bars.reduce((s, b) => s + b.count, 0)
    };
  }, [reminders, now, timeZone]);

  // Crowded day warning (3+ tasks on same day).
  const crowdedDay = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of nonSecurityActive) {
      if (r.isCancelled) continue;
      const k = formatYmdInZone(r.deadlineMillis, timeZone);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return (
      Array.from(counts.entries())
        .filter(([k, c]) => c >= 3 && k >= todayYmd)
        .sort((a, b) => a[0].localeCompare(b[0]))[0] ?? null
    );
  }, [nonSecurityActive, timeZone, todayYmd]);

  const unreadCount = notifications.filter((n) => !n.isRead).length;
  const selectedReminder = selectedReminderId ? reminders.find((r) => r.id === selectedReminderId) ?? null : null;

  const activeAccountObj =
    accounts.find((a) => a.email.toLowerCase() === activeAccountEmail.toLowerCase()) ??
    accounts.find((a) => a.is_primary) ??
    null;
  const activeDisplayName = activeAccountObj?.display_name || user.displayName || activeAccountEmail;
  const activeInitial = emailInitial(activeDisplayName, activeAccountEmail || user.email);
  const activeAvatarColor = colorIntToHex(activeAccountObj?.color);

  const summaryParts: string[] = [];
  if (overdueList.length > 0) summaryParts.push(`${overdueList.length} overdue`);
  summaryParts.push(`${dueTodayList.length} due today`);
  if (nonSecurityActive.filter((r) => r.deadlineMillis < weekEnd).length > dueTodayList.length + overdueList.length) {
    summaryParts.push(`${nonSecurityActive.filter((r) => r.deadlineMillis < weekEnd).length} this week`);
  }
  const todaySubtitle = `${summaryParts.join(" · ")} · ${fmtLastSynced(lastSyncedAt, now)}`;

  if (accountsLoaded && accounts.length === 0 && !skipGmailPrompt) {
    return <ConsentGate user={user} onSkip={() => setSkipGmailPrompt(true)} onSignOut={() => void signOut()} />;
  }

  function handleOpenMail(r: ReminderDTO) {
    void openMailViewer(r.sourceType, r.sourceId, r.externalId, r.subject || r.title, r.id);
  }

  const mailAccountForViewer = mailDetail
    ? accounts.find((a) => {
        if (mailDetail.accountEmail) {
          return a.email.toLowerCase() === mailDetail.accountEmail.toLowerCase();
        }
        const matchReminder = mailDetail.reminderId ? reminders.find((r) => r.id === mailDetail.reminderId) : null;
        return matchReminder
          ? a.email.toLowerCase() === matchReminder.sourceId.toLowerCase()
          : a.email.toLowerCase() === activeAccountEmail.toLowerCase();
      })
    : undefined;

  const topReview = reviewItems[0] ?? null;
  const activeToast = toasts[0] ?? null;
  const extraToastCount = Math.max(0, toasts.length - 1);

  async function handleInstallApp() {
    if (installPrompt) {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      setInstallPrompt(null);
      setUpdateStatusText(
        choice.outcome === "accepted"
          ? "Installing MailMind to your Home Screen…"
          : "Install cancelled. Tap Install app anytime."
      );
      return;
    }
    setUpdateStatusText(
      "To install on your phone: Android Chrome → browser menu (⋮) → Install app / Add to Home screen. iPhone Safari → Share → Add to Home Screen."
    );
  }

  async function handleManualUpdateCheck() {
    setCheckingUpdate(true);
    setUpdateStatusText("");
    try {
      if (swRegRef.current) {
        await swRegRef.current.update().catch(() => undefined);
      }
      const res = await fetch("/api/version", { cache: "no-store" });
      if (!res.ok) {
        setUpdateStatusText("Could not check for updates right now.");
        return;
      }
      const data = (await res.json()) as {
        version?: string;
        buildId?: string;
        android?: { downloadUrl?: string; latestVersionName?: string };
      };
      const incoming = (data.buildId || "").trim();
      const verLabel = `v${data.version || "1.0.0"}`;
      setAppVersionLabel(verLabel);
      if (data.android?.downloadUrl?.startsWith("https://")) {
        setAndroidDownloadUrl(data.android.downloadUrl);
        setAndroidVersionName(data.android.latestVersionName || "");
      }
      if (waitingWorker || (initialBuildIdRef.current && incoming && incoming !== initialBuildIdRef.current)) {
        setUpdateAvailable({ buildId: incoming || "sw-update", version: data.version || "new" });
        setUpdateStatusText("New version available! Tap Update now to install.");
      } else {
        setUpdateStatusText(`You are on the latest version (${verLabel}).`);
      }
    } catch {
      setUpdateStatusText("Could not check for updates right now.");
    } finally {
      setCheckingUpdate(false);
    }
  }

  function applyWebUpdate() {
    if ("caches" in window) {
      void caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))).catch(() => undefined);
    }
    if (waitingWorker) {
      let reloaded = false;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (reloaded) return;
        reloaded = true;
        window.location.reload();
      });
      waitingWorker.postMessage({ type: "SKIP_WAITING" });
      setTimeout(() => {
        if (!reloaded) window.location.reload();
      }, 1200);
      return;
    }
    window.location.reload();
  }

  return (
    <div className="v2-app">
      {/* Desktop Top Bar (matching New desktop layout.png) */}
      <header className="v2-topbar">
        <div className="v2-topbar-left">
          <button type="button" className="v2-brand" onClick={() => setTab("today")} style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <img src="/icon.svg?v=3" alt="" width={26} height={26} style={{ borderRadius: 7, flexShrink: 0 }} />
            MailMind
          </button>
          <nav className="v2-nav" aria-label="Primary navigation">
            <button type="button" className={`v2-nav-pill ${tab === "today" ? "active" : ""}`} onClick={() => setTab("today")}>
              Today
            </button>
            <button type="button" className={`v2-nav-pill ${tab === "inbox" ? "active" : ""}`} onClick={() => setTab("inbox")}>
              Inbox
              {(reviewItems.length > 0 || unreadCount > 0) && (
                <span className="v2-nav-dot">{reviewItems.length + unreadCount}</span>
              )}
            </button>
            <button type="button" className={`v2-nav-pill ${tab === "calendar" ? "active" : ""}`} onClick={() => setTab("calendar")}>
              Calendar
            </button>
            <button type="button" className={`v2-nav-pill ${tab === "insights" ? "active" : ""}`} onClick={() => setTab("insights")}>
              Insights
            </button>
            <button type="button" className={`v2-nav-pill ${tab === "connections" ? "active" : ""}`} onClick={() => setTab("connections")}>
              Connections
            </button>
          </nav>
        </div>

        <div className="v2-topbar-right">
          <button type="button" className="v2-add-pill" onClick={() => setAddOpen(true)}>
            Add reminder
          </button>
          <button
            type="button"
            className="v2-avatar"
            style={{ background: activeAvatarColor, color: "#FFFFFF" }}
            aria-label={`Connections and account for ${activeDisplayName}`}
            onClick={() => setTab("connections")}
          >
            {activeInitial}
          </button>
        </div>
      </header>

      <main className="v2-container">
        {/* Mobile header shortcuts (44px+ touch targets) */}
        <div className="v2-mobile-shortcuts" aria-label="Quick actions">
          <button
            type="button"
            className="btn v2-mobile-pill"
            onClick={() => {
              setTab("inbox");
              setInboxSub("review");
            }}
          >
            Review{reviewItems.length > 0 ? ` (${reviewItems.length})` : ""}
          </button>
          <button type="button" className="btn v2-mobile-pill" onClick={() => setTab("connections")}>
            Connections
          </button>
          <button type="button" className="btn v2-mobile-pill primary" onClick={() => setAddOpen(true)}>
            + Add
          </button>
        </div>

        {/* Status, Undo, Mute, Error & Reconnect banners */}
        {loadError && (
          <div className="sync-banner error" role="alert">
            <span>{loadError}</span>
            <button type="button" className="btn btn-sm" onClick={() => void loadAll()}>Retry</button>
          </div>
        )}

        {undoDismiss && (
          <div className="sync-banner info" role="status">
            <span>Marked <strong>{undoDismiss.title}</strong> as not important.</span>
            <div className="sync-banner-actions">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void patchReminder(undoDismiss.id, "reopen")}
              >
                Undo
              </button>
              <button type="button" className="icon-close" aria-label="Dismiss" onClick={() => setUndoDismiss(null)}>
                &times;
              </button>
            </div>
          </div>
        )}

        {muteSuggestion && (
          <div className="sync-banner" role="status">
            <span>
              You dismissed <strong>{muteSuggestion.senderDisplay}</strong> {muteSuggestion.count} times. Mute future mail from this sender?
            </span>
            <div className="sync-banner-actions">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => void saveSenderRule(muteSuggestion.senderKey, "MUTE")}
              >
                Mute sender
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setMuteSuggestion(null)}>Keep</button>
            </div>
          </div>
        )}

        {syncError && (
          <div className="sync-banner error" role="alert">
            <span>{syncError}</span>
            <div className="sync-banner-actions">
              {syncErrorCode === "gmail_api_disabled" && (
                <a className="btn btn-sm" href={GMAIL_API_LIBRARY_URL} target="_blank" rel="noopener noreferrer">
                  Enable Gmail API
                </a>
              )}
              {needsReconnect ? (
                <a className="btn btn-sm btn-primary" href={`/api/auth/google?mode=gmail&hint=${encodeURIComponent(activeAccountEmail)}`}>
                  Reconnect
                </a>
              ) : (
                <button type="button" className="btn btn-sm" onClick={() => void syncGmail(syncResume ?? undefined)}>
                  Retry
                </button>
              )}
            </div>
          </div>
        )}

        {(syncing || statusMsg) && !syncError && (
          <div className="sync-banner" role="status">
            <span>{statusMsg || (syncProgress ? `Checked ${syncProgress.scanned} emails…` : "Working…")}</span>
            <div className="sync-banner-actions">
              {syncing ? (
                <button type="button" className="btn btn-sm" onClick={() => { stopSyncRef.current = true; }}>
                  Pause
                </button>
              ) : syncResume ? (
                <button type="button" className="btn btn-sm btn-primary" onClick={() => void syncGmail(syncResume)}>
                  Resume
                </button>
              ) : (
                <button type="button" className="icon-close" aria-label="Close message" onClick={() => setStatusMsg("")}>
                  &times;
                </button>
              )}
            </div>
          </div>
        )}

        {activeToast && (
          <div className="sync-banner info" role="status">
            <span>
              <strong>{activeToast.title}</strong> — {activeToast.message}
              {extraToastCount > 0 ? ` (+${extraToastCount} more)` : ""}
            </span>
            <div className="sync-banner-actions">
              {activeToast.reminderId && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    setPendingFocusId(activeToast.reminderId);
                    setToasts((prev) => prev.filter((t) => t.id !== activeToast.id));
                  }}
                >
                  Open
                </button>
              )}
              <button type="button" className="icon-close" aria-label="Dismiss alert" onClick={() => setToasts((prev) => prev.slice(1))}>
                &times;
              </button>
            </div>
          </div>
        )}

        {/* ===== TAB: TODAY (2-column desktop, 1-column mobile) ===== */}
        {tab === "today" && (
          <section className="v2-today-grid" aria-label="Today overview">
            <div className="v2-today-left">
              <div className="v2-greeting">
                <h1>{getGreeting(now, timeZone, activeDisplayName)}</h1>
                <p>{todaySubtitle}</p>
              </div>

              {crowdedDay && (
                <div className="sync-banner" style={{ marginTop: 14, marginBottom: 0 }}>
                  <span>
                    Workload heads up: <strong>{crowdedDay[1]} deadlines</strong> fall on {crowdedDay[0]}. Plan ahead.
                  </span>
                  <button type="button" className="rail-link" onClick={() => setTab("calendar")}>
                    Open calendar
                  </button>
                </div>
              )}

              <h2 className="v2-section-title">Do these first</h2>

              {!remindersLoaded ? (
                <div className="v2-card v2-empty-card">
                  <h3>Loading your deadlines…</h3>
                  <p className="v2-empty-sm">Showing your saved tasks first.</p>
                </div>
              ) : topThree.length === 0 ? (
                <div className="v2-card v2-empty-card">
                  <h3>All clear for today</h3>
                  <p className="v2-empty-sm">Sync Gmail to find deadlines or add a reminder manually.</p>
                  <div className="empty-actions">
                    <button type="button" className="btn btn-primary" disabled={syncing} onClick={() => void syncGmail()}>
                      {syncing ? "Syncing…" : "Sync Gmail"}
                    </button>
                    <button type="button" className="btn" onClick={() => setAddOpen(true)}>Add reminder</button>
                  </div>
                </div>
              ) : (
                <div className="v2-first-list">
                  {topThree.map((item, idx) => {
                    const r = item.reminder;
                    const amount = extractAmount(`${r.title} ${r.sourceSentence}`);
                    const dueLabel = fmtDateOrDateTime(r.deadlineMillis, r.hasTime, timeZone);
                    const metaText = amount ? `Due ${dueLabel} · ${amount}` : `Due ${dueLabel} · ${item.reason}`;
                    return (
                      <article
                        key={r.id}
                        id={`reminder-${r.id}`}
                        className="v2-first-card"
                        role="button"
                        tabIndex={0}
                        style={highlightedId === r.id ? { borderColor: "var(--primary)", borderWidth: 2 } : undefined}
                        onClick={() => setSelectedReminderId(r.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelectedReminderId(r.id);
                          }
                        }}
                      >
                        <span className="v2-rank-num" aria-label={`Priority ${idx + 1}`}>{idx + 1}</span>
                        <div className="v2-first-body">
                          <div className="v2-first-title">{r.title}</div>
                          <div className="v2-first-meta">{metaText}</div>
                          <div className="v2-first-source">{getSourcePhrase(r, user.email)}</div>
                        </div>
                        <button
                          type="button"
                          className="v2-done-pill"
                          aria-label={`Mark ${r.title} done`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void patchReminder(r.id, "done");
                          }}
                        >
                          Done
                        </button>
                      </article>
                    );
                  })}
                </div>
              )}

              <section className="v2-card v2-coming-card" aria-label="Coming up">
                <div className="v2-card-head" style={{ marginBottom: 4 }}>
                  <h2 className="v2-coming-head" style={{ margin: 0 }}>Coming up</h2>
                  <button
                    type="button"
                    className="rail-link"
                    onClick={() => {
                      setTab("inbox");
                      setInboxSub("tasks");
                    }}
                  >
                    See all
                  </button>
                </div>
                {comingUp.length === 0 ? (
                  <p className="v2-empty-sm" style={{ paddingTop: 8 }}>No additional upcoming deadlines right now.</p>
                ) : (
                  <div className="v2-coming-list">
                    {comingUp.map((r) => (
                      <div
                        key={r.id}
                        id={`reminder-${r.id}`}
                        className="v2-coming-row"
                        role="button"
                        tabIndex={0}
                        onClick={() => setSelectedReminderId(r.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelectedReminderId(r.id);
                          }
                        }}
                      >
                        <span className="v2-coming-date">{fmtWeekdayDate(r.deadlineMillis, timeZone)}</span>
                        <span className="v2-coming-title">{r.title}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>

            <aside className="v2-today-right" aria-label="Overview widgets">
              <TodayRightCharts
                typeData={typeData}
                weekBars={weekBars}
                completedThisWeek={completedThisWeek}
                onOpenInsights={() => setTab("insights")}
                onSelectCategory={(catKey) => {
                  setTab("inbox");
                  setInboxSub("tasks");
                  setStudentTag(catKey === "billing" ? "BILLS" : "ALL");
                }}
              />

              <section className="v2-card" aria-label="Needs review">
                <div className="v2-card-head">
                  <h3>Needs review ({reviewItems.length})</h3>
                  {reviewItems.length > 1 && (
                    <button
                      type="button"
                      className="rail-link"
                      onClick={() => {
                        setTab("inbox");
                        setInboxSub("review");
                      }}
                    >
                      View all
                    </button>
                  )}
                </div>
                {!topReview ? (
                  <p className="v2-empty-sm">All caught up. Uncertain emails land here with no alerts.</p>
                ) : (
                  <>
                    <p className="v2-review-text">
                      <strong>{topReview.title}</strong> — {topReview.reviewReason || "Low confidence date detected."}
                    </p>
                    <div className="v2-review-btns">
                      <button
                        type="button"
                        className="v2-outline-pill"
                        onClick={() => void patchReminder(topReview.id, "not_deadline")}
                      >
                        Not a task
                      </button>
                      <button
                        type="button"
                        className="v2-outline-pill"
                        onClick={() => void patchReminder(topReview.id, "confirm_task")}
                      >
                        Add task
                      </button>
                    </div>
                  </>
                )}
              </section>
            </aside>
          </section>
        )}

        {/* ===== TAB: INBOX ===== */}
        {tab === "inbox" && (
          <section className="v2-inbox" aria-label="Inbox">
            <div className="v2-greeting" style={{ marginBottom: 4 }}>
              <h1>Inbox</h1>
              <p>Tasks, uncertain items waiting for review, bills, alerts, completed work, and live Gmail search.</p>
            </div>

            <div className="v2-subtabs" role="tablist" aria-label="Inbox sections">
              {([
                ["tasks", `Tasks (${filteredActive.length})`],
                ["review", `Needs review (${reviewItems.length})`],
                ["bills", `Bills (${billsList.length})`],
                ["alerts", `Alerts${unreadCount > 0 ? ` (${unreadCount})` : ""}`],
                ["done", `Done (${doneList.length})`],
                ["mail", "All mail"]
              ] as Array<[InboxSubTab, string]>).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={inboxSub === k}
                  className={`filter-chip ${inboxSub === k ? "active" : ""}`}
                  onClick={() => setInboxSub(k)}
                >
                  {label}
                </button>
              ))}
            </div>

            {inboxSub === "tasks" && (
              <>
                <div className="filter-chips" aria-label="Category filter">
                  {STUDENT_TAGS.map((tg) => (
                    <button
                      key={tg.key}
                      type="button"
                      className={`filter-chip ${studentTag === tg.key ? "active" : ""}`}
                      onClick={() => setStudentTag(tg.key)}
                    >
                      {tg.label}
                    </button>
                  ))}
                </div>
                <div className="v2-card">
                  {filteredActive.length === 0 ? (
                    <div className="v2-empty-card">
                      <h3>No tasks matching this filter</h3>
                      <p className="v2-empty-sm">Try &ldquo;All&rdquo; or sync Gmail to find new deadlines.</p>
                    </div>
                  ) : (
                    <>
                      {filteredActive.slice(0, visibleCount).map((r) => (
                        <ReminderRow
                          key={r.id}
                          reminder={r}
                          now={now}
                          timeZone={timeZone}
                          primaryEmail={user.email}
                          highlighted={highlightedId === r.id}
                          onSelect={(sel) => setSelectedReminderId(sel.id)}
                          onDone={(id) => void patchReminder(id, "done")}
                          onNotImportant={(id) => void patchReminder(id, "not_important")}
                        />
                      ))}
                      {filteredActive.length > visibleCount && (
                        <div className="load-more-row">
                          <button type="button" className="btn" onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}>
                            Show more ({filteredActive.length - visibleCount} remaining)
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </>
            )}

            {inboxSub === "review" && (
              <div className="review-list">
                {reviewItems.length === 0 ? (
                  <div className="v2-card v2-empty-card">
                    <h3>Nothing waiting for review</h3>
                    <p className="v2-empty-sm">Low-confidence or ambiguous emails appear here without sending alerts.</p>
                  </div>
                ) : (
                  reviewItems.slice(0, visibleCount).map((r) => (
                    <article key={r.id} id={`reminder-${r.id}`} className="v2-card review-card">
                      <div className="review-card-top">
                        <div>
                          <div className="review-card-title">{r.title}</div>
                          <div className="review-card-meta">
                            {fmtDateOrDateTime(r.deadlineMillis, r.hasTime, timeZone)} · {r.sender || r.sourceId} · {r.confidence}% confidence
                          </div>
                        </div>
                        <button type="button" className="rail-link" onClick={() => setSelectedReminderId(r.id)}>
                          Details
                        </button>
                      </div>
                      {r.reviewReason && <div className="review-reason">{r.reviewReason}</div>}
                      {r.sourceSentence && <div className="review-quote">&ldquo;{cleanDisplayText(r.sourceSentence)}&rdquo;</div>}
                      {aiSuggestionMap[r.id] && <div className="notif-feedback">{aiSuggestionMap[r.id]}</div>}
                      <div className="review-card-actions">
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => void patchReminder(r.id, "confirm_task")}>
                          This is a task
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => void patchReminder(r.id, "not_deadline")}>
                          Not a task
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => void patchReminder(r.id, "not_important")}>
                          Not important
                        </button>
                        {aiConfigured && !aiSuggestionMap[r.id] && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              if (!aiConsent) {
                                if (!window.confirm("Send a redacted snippet (OTPs and phone numbers removed) to the AI model to classify this uncertain email?")) return;
                                void runOptionalAiTriage(r, true);
                              } else {
                                void runOptionalAiTriage(r, false);
                              }
                            }}
                          >
                            Ask AI
                          </button>
                        )}
                      </div>
                    </article>
                  ))
                )}
              </div>
            )}

            {inboxSub === "bills" && (
              <div className="v2-card">
                {billsList.length === 0 ? (
                  <div className="v2-empty-card">
                    <h3>No bills or bookings</h3>
                    <p className="v2-empty-sm">Strict bill detection only keeps emails with bill keywords and an amount or due date.</p>
                  </div>
                ) : (
                  billsList.slice(0, visibleCount).map((r) => (
                    <ReminderRow
                      key={r.id}
                      reminder={r}
                      now={now}
                      timeZone={timeZone}
                      primaryEmail={user.email}
                      highlighted={highlightedId === r.id}
                      onSelect={(sel) => setSelectedReminderId(sel.id)}
                      onDone={(id) => void patchReminder(id, "done")}
                      onNotImportant={(id) => void patchReminder(id, "not_important")}
                    />
                  ))
                )}
              </div>
            )}

            {inboxSub === "alerts" && (
              <div className="v2-card">
                <div className="v2-card-head">
                  <h3>Alerts</h3>
                  {unreadCount > 0 && (
                    <button type="button" className="btn btn-sm" onClick={() => void markAllRead()}>
                      Mark all read
                    </button>
                  )}
                </div>
                {notifications.length === 0 ? (
                  <p className="v2-empty-sm">No alerts fired yet. Configure Web Push in Connections for background tray alerts.</p>
                ) : (
                  notifications.slice(0, visibleCount).map((n) => (
                    <div
                      key={n.id}
                      className={`alert-item ${n.isRead ? "" : "unread"}`}
                      onClick={() => {
                        if (n.reminderId) setPendingFocusId(n.reminderId);
                      }}
                    >
                      <div className="alert-item-top">
                        <strong>{n.title}</strong>
                        <span className="alert-time">{fmtShortDate(n.firedAtMillis, timeZone)}</span>
                      </div>
                      <p className="v2-empty-sm">{n.message}</p>
                    </div>
                  ))
                )}
              </div>
            )}

            {inboxSub === "done" && (
              <div className="v2-card">
                {doneList.length === 0 ? (
                  <div className="v2-empty-card">
                    <h3>No completed tasks yet</h3>
                    <p className="v2-empty-sm">Tasks you mark Done appear here with Undo.</p>
                  </div>
                ) : (
                  <>
                    {doneList.slice(0, visibleCount).map((r) => (
                      <ReminderRow
                        key={r.id}
                        reminder={r}
                        now={now}
                        timeZone={timeZone}
                        primaryEmail={user.email}
                        highlighted={highlightedId === r.id}
                        onSelect={(sel) => setSelectedReminderId(sel.id)}
                        onDone={(id) => void patchReminder(id, "done")}
                        onReopen={(id) => void patchReminder(id, "reopen")}
                      />
                    ))}
                    {doneList.length > visibleCount && (
                      <div className="load-more-row">
                        <button type="button" className="btn" onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}>
                          Show more ({doneList.length - visibleCount} remaining)
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {inboxSub === "mail" && (
              <div>
                <form
                  className="mail-toolbar"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void loadMail({ reset: true });
                  }}
                >
                  <input
                    type="search"
                    placeholder="Search Gmail (live, never stored)…"
                    value={mailQuery}
                    onChange={(e) => setMailQuery(e.target.value)}
                  />
                  {mailAccounts.length > 1 && (
                    <select
                      aria-label="Gmail account"
                      value={mailAccountId}
                      onChange={(e) => {
                        const id = Number(e.target.value);
                        setMailAccountId(id);
                        void loadMail({ reset: true, accountId: id });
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
                        setMailIncludeAll(e.target.checked);
                        void loadMail({ reset: true, includeAll: e.target.checked });
                      }}
                    />
                    All labels
                  </label>
                  <button type="submit" className="btn btn-primary btn-sm" disabled={mailLoading}>
                    {mailLoading ? "Loading…" : "Search"}
                  </button>
                </form>

                {mailError && <div className="sync-banner error">{mailError}</div>}
                {mailLoadedOnce && !mailError && (
                  <div className="mail-count">
                    Showing {mailItems.length}{mailEstimate > mailItems.length ? ` of ~${mailEstimate}` : ""} emails
                  </div>
                )}

                <div className="mail-list">
                  {mailItems.map((m) => (
                    <article
                      key={`${m.accountEmail}:${m.externalId}`}
                      className="mail-row"
                      role="button"
                      tabIndex={0}
                      onClick={() => void openMailViewer("EMAIL", m.accountEmail, m.externalId, m.subject, m.reminderId ?? undefined)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          void openMailViewer("EMAIL", m.accountEmail, m.externalId, m.subject, m.reminderId ?? undefined);
                        }
                      }}
                    >
                      <div className="mail-row-head">
                        <span className="mail-row-subject">{m.subject || "(No subject)"}</span>
                        <span className="mail-row-date">{fmtShortDate(m.receivedAtMillis, timeZone)}</span>
                      </div>
                      <div className="review-card-meta">{m.sender}</div>
                      <div className="mail-row-snippet">{cleanDisplayText(m.snippet)}</div>
                      <div className="mail-row-foot">
                        {m.reminderId && <span className="tag LOW">Tracked task</span>}
                        {m.labels.filter((l) => DISPLAY_LABELS.has(l)).slice(0, 3).map((l) => (
                          <span key={l} className="tag src">{formatGmailLabel(l)}</span>
                        ))}
                      </div>
                    </article>
                  ))}
                </div>

                {mailNextToken && (
                  <div className="load-more-row">
                    <button
                      type="button"
                      className="btn"
                      disabled={mailLoading}
                      onClick={() => void loadMail({ pageToken: mailNextToken })}
                    >
                      {mailLoading ? "Loading…" : "Load more emails"}
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* ===== TAB: CALENDAR ===== */}
        {tab === "calendar" && (
          <section aria-label="Calendar">
            <div className="v2-greeting" style={{ marginBottom: 16 }}>
              <h1>Calendar</h1>
              <p>Inspect deadlines by day or open them straight in Google Calendar.</p>
            </div>
            <CalendarView
              reminders={reminders}
              timeZone={timeZone}
              onSelectTask={(id) => setSelectedReminderId(id)}
              onDone={(id) => void patchReminder(id, "done")}
            />
          </section>
        )}

        {/* ===== TAB: INSIGHTS ===== */}
        {tab === "insights" && (
          <section aria-label="Insights">
            <div className="v2-greeting" style={{ marginBottom: 16 }}>
              <h1>Insights</h1>
              <p>Flat 2D charts built strictly from your saved tasks, reviews, and sync runs.</p>
            </div>
            <InsightsView
              accounts={accounts}
              timeZone={timeZone}
              onSelectTask={(id) => setSelectedReminderId(id)}
            />
          </section>
        )}

        {/* ===== TAB: CONNECTIONS ===== */}
        {tab === "connections" && (
          <section aria-label="Connections">
            <div className="v2-greeting" style={{ marginBottom: 16 }}>
              <h1>Connections</h1>
              <p>Manage Gmail accounts, optional reply permission, Android notification sources, alerts, and privacy.</p>
            </div>
            <ConnectionsView
              accounts={accounts}
              activeAccountEmail={activeAccountEmail}
              senderRules={senderRules}
              syncing={syncing}
              dark={dark}
              aiConfigured={aiConfigured}
              canInstallApp={Boolean(installPrompt)}
              isStandalone={isStandalone}
              updateAvailable={Boolean(updateAvailable)}
              checkingUpdate={checkingUpdate}
              appVersionLabel={appVersionLabel}
              updateStatusText={updateStatusText}
              androidDownloadUrl={androidDownloadUrl}
              androidVersionName={androidVersionName}
              onInstallApp={() => void handleInstallApp()}
              onCheckForUpdates={() => void handleManualUpdateCheck()}
              onApplyUpdate={applyWebUpdate}
              onSwitchAccount={(acct) => void switchAccount(acct)}
              onUnlinkAccount={(acct) => void unlinkAccount(acct)}
              onAddAccount={() => setAddAccountConsentOpen(true)}
              onSync={() => void syncGmail()}
              onRepairSync={() => void syncGmail(undefined, undefined, true)}
              onCleanupNoise={() => void cleanupNoise()}
              onOpenNotifications={() => setNotifSettingsOpen(true)}
              onOpenRules={() => {
                setSenderRulesOpen(true);
                void loadSenderRules();
              }}
              onToggleDark={() => setDark((d) => !d)}
              onSignOut={() => void signOut()}
              onDeleteAccount={() => void deleteAccount()}
            />
          </section>
        )}
      </main>

      {/* Mobile Bottom Nav (4 items, 46px+ touch targets) */}
      <nav className="v2-bottom-nav" aria-label="Mobile navigation">
        {([
          ["today", "Today"],
          ["inbox", "Inbox"],
          ["calendar", "Calendar"],
          ["insights", "Insights"]
        ] as Array<[MainTab, string]>).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={`v2-bnav-btn ${tab === k ? "active" : ""}`}
            onClick={() => setTab(k)}
          >
            {label}
          </button>
        ))}
      </nav>

      {/* Side Panel (Desktop) / Bottom Sheet (Mobile) */}
      {selectedReminder && (
        <ReminderDetailPanel
          reminder={selectedReminder}
          timeZone={timeZone}
          primaryEmail={user.email}
          isMobile={isMobile}
          onClose={() => setSelectedReminderId(null)}
          onDone={(id) => void patchReminder(id, "done")}
          onReopen={(id) => void patchReminder(id, "reopen")}
          onSnooze={(id) => void patchReminder(id, "snooze_1h")}
          onNotDeadline={(id) => void patchReminder(id, "not_important")}
          onConfirmTask={(id) => void patchReminder(id, "confirm_task")}
          onMarkCorrect={(id) => void patchReminder(id, "mark_correct")}
          onRemove={(id) => void removeReminder(id)}
          onOpenMail={handleOpenMail}
          onSaveDate={saveReminderDate}
          onSenderRule={(sender, rule) => void saveSenderRule(sender, rule)}
        />
      )}

      {/* Lazy-loaded Mail Viewer with opt-in Reply confirmation */}
      {mailDetail?.open && (
        <MailViewerModal
          mailDetail={mailDetail}
          accountEmail={mailAccountForViewer?.email || activeAccountEmail}
          sendEnabled={Boolean(mailAccountForViewer?.send_enabled)}
          timeZone={timeZone}
          isMobile={isMobile}
          onClose={() => setMailDetail(null)}
          onMarkDone={(id) => void patchReminder(id, "done")}
          onSenderRule={(sender, rule) => void saveSenderRule(sender, rule)}
        />
      )}

      <AddReminderModal
        open={addOpen}
        timeZone={timeZone}
        onClose={() => setAddOpen(false)}
        onSave={saveManualReminder}
      />

      <AddAccountConsentModal
        open={addAccountConsentOpen}
        onClose={() => setAddAccountConsentOpen(false)}
      />

      <SenderRulesModal
        open={senderRulesOpen}
        rules={senderRules}
        onClose={() => setSenderRulesOpen(false)}
        onDeleteRule={(id) => void deleteSenderRule(id)}
        onPromoteMute={(senderKey) => void saveSenderRule(senderKey, "MUTE")}
      />

      <NotificationsModal
        open={notifSettingsOpen}
        onClose={() => setNotifSettingsOpen(false)}
        onSubscriptionChange={(hasPushSub) => {
          if (hasPushSub) {
            if (pollTimerRef.current) {
              clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
            }
          } else if (!pollTimerRef.current) {
            pollTimerRef.current = setInterval(() => void checkAlerts(), 30_000);
          }
        }}
      />

      {updateAvailable && (
        <div className="update-bottom-toast" role="status" aria-live="polite">
          <span>Update available</span>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button type="button" className="btn-update" onClick={applyWebUpdate}>
              Update
            </button>
            <button
              type="button"
              className="update-close"
              aria-label="Dismiss update notice"
              onClick={() => setUpdateAvailable(null)}
            >
              &times;
            </button>
          </div>
        </div>
      )}

      {whatsNewModal && (
        <div className="modal-backdrop" onClick={() => setWhatsNewModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="What is new in MailMind">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <h2>MailMind updated</h2>
              <button type="button" className="icon-close" onClick={() => setWhatsNewModal(null)}>&times;</button>
            </div>
            <p className="v2-empty-sm" style={{ marginBottom: 12 }}>
              You&apos;re now running <strong>{whatsNewModal.label}</strong>. Here&apos;s what changed:
            </p>
            <ul className="conn-steps" style={{ marginBottom: 18 }}>
              {whatsNewModal.highlights.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button type="button" className="btn btn-primary" onClick={() => setWhatsNewModal(null)}>
                Got it
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
