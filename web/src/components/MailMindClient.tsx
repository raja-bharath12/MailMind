"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  DAY_MS,
  getBillingSubLabel,
  getCategoryGroup,
  isDayBeforeAlertCandidate,
  isSecurityAlertText,
  matchesStudentTag,
  mergeDuplicateItems,
  shouldKeepActiveReminder,
  startOfDayWithOffset,
  toYmdWithOffset
} from "@/lib/categories";
import { formatYmdInZone, startOfDayInZone } from "@/lib/timezone";
import type {
  NotificationDTO,
  Priority,
  ReminderDTO,
  SessionUser,
  StudentTag,
  TaskCategory
} from "@/lib/types";
import AddReminderModal from "./AddReminderModal";
import {
  cleanDisplayText,
  colorIntToHex,
  detectMobileBrowser,
  DISPLAY_LABELS,
  emailInitial,
  fmtDateOrDateTime,
  fmtLastSynced,
  fmtShortDate,
  fmtTodayHeader,
  formatGmailLabel,
  getBrowserTimeZone,
  getGmailUrl,
  GMAIL_API_LIBRARY_URL,
  SYNC_ERROR_COPY,
  toYmd
} from "./format";
import MailViewerModal from "./MailViewerModal";
import NotificationsModal, { getActivePushEndpoint } from "./NotificationsModal";
import {
  AddAccountConsentModal,
  ConsentGate,
  MoreSheet,
  SenderRulesModal
} from "./Modals";
import { RightRailPanels } from "./NeedsReviewPanel";
import NextDeadlineHero from "./NextDeadlineHero";
import ReminderDetailPanel from "./ReminderDetailPanel";
import ReminderRow from "./ReminderRow";
import type {
  AccountInfo,
  MailAccountOption,
  MailDetailState,
  MailMessageItem,
  SenderRuleItem,
  WorkDoneResponse
} from "./types_ui";
import WorkDoneDrawer from "./WorkDoneDrawer";

type TabKey = "today" | "upcoming" | "review" | "bills" | "done" | "notifications" | "mail";

const STUDENT_TAGS: Array<{ key: StudentTag; label: string }> = [
  { key: "ALL", label: "All" },
  { key: "WORK", label: "Work" },
  { key: "STUDY", label: "Study" },
  { key: "APPLICATIONS", label: "Applications" },
  { key: "BILLS", label: "Bills" }
];

export default function MailMindClient({ user }: { user: SessionUser }) {
  const [tab, setTab] = useState<TabKey>("today");
  const [studentTag, setStudentTag] = useState<StudentTag>("ALL");
  const [timeZone, setTimeZone] = useState<string>(() => user.timezone && user.timezone !== "UTC" ? user.timezone : getBrowserTimeZone());
  const [reminders, setReminders] = useState<ReminderDTO[]>([]);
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
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [chartRange, setChartRange] = useState<"day" | "month" | "year">("day");
  const [chartValue, setChartValue] = useState(() => toYmd(Date.now(), getBrowserTimeZone()));
  const [workDone, setWorkDone] = useState<WorkDoneResponse | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [dark, setDark] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const autoSyncedRef = useRef(false);
  const stopSyncRef = useRef(false);
  const syncRunningRef = useRef(false);
  const avatarWrapRef = useRef<HTMLDivElement | null>(null);

  // Live All Mail state (full bodies never persisted in DB)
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

  const loadAll = useCallback(async (overrideAccount?: string) => {
    const acct = (overrideAccount ?? activeAccountEmail).trim();
    const browserTz = getBrowserTimeZone();
    const tzOffset = new Date().getTimezoneOffset();
    const common = `tzOffset=${tzOffset}&timezone=${encodeURIComponent(browserTz)}${acct ? `&account=${encodeURIComponent(acct)}` : ""}`;
    const [rRes, nRes] = await Promise.all([
      fetch(`/api/reminders?${common}`, { cache: "no-store" }),
      fetch(`/api/notifications?${common}`, { cache: "no-store" })
    ]);
    if (rRes.ok) {
      const data = (await rRes.json()) as { reminders: ReminderDTO[]; timeZone?: string };
      setReminders(data.reminders);
      if (data.timeZone) setTimeZone(data.timeZone);
    }
    if (nRes.ok) {
      const data = (await nRes.json()) as { notifications: NotificationDTO[] };
      setNotifications(data.notifications);
    }
  }, [activeAccountEmail]);

  const loadWorkDone = useCallback(
    async (range: "day" | "month" | "year", value: string, overrideAccount?: string) => {
      const acct = (overrideAccount ?? activeAccountEmail).trim();
      const browserTz = getBrowserTimeZone();
      const tzOffset = new Date().getTimezoneOffset();
      const acctParam = acct ? `&account=${encodeURIComponent(acct)}` : "";
      const res = await fetch(
        `/api/work-done?range=${range}&value=${encodeURIComponent(value)}&tzOffset=${tzOffset}&timezone=${encodeURIComponent(browserTz)}${acctParam}`,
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
      // Ignore transient errors.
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
        await Promise.all([loadSenderRules(), loadAll(), loadWorkDone(chartRange, chartValue)]);
      }
    },
    [loadSenderRules, loadAll, loadWorkDone, chartRange, chartValue]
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
      if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
        for (const n of data.triggered) {
          const titleText = `MailMind · ${n.title}`;
          const opts = { body: n.message, tag: `mailmind-${n.id}`, data: { reminderId: n.reminderId } };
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
      let hasMore = true;
      let batches = 0;
      let consecutiveRetries = 0;
      const MAX_CONSECUTIVE_RETRIES = 5;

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
            await sleepWithCancel(1100);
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
            nextAccountIndex?: number;
            errorCode?: string | null;
            retryAfterSeconds?: number;
            timeZone?: string;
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
          accountIndex = d.nextAccountIndex ?? accountIndex + 1;
          setNeedsReconnect(false);
          if (!hasMore) setLastSyncedAt(Date.now());
          setSyncProgress({ scanned: totalScanned, estimated: estimatedTotal, added: totalAdded });

          const estLabel = estimatedTotal > totalScanned ? ` / ~${estimatedTotal}` : "";
          setStatusMsg(
            hasMore
              ? `Scanning mail… ${totalScanned}${estLabel} checked · ${totalAdded} new`
              : totalAdded > 0 || totalUpdated > 0
                ? `Synced ${totalScanned} emails · ${totalAdded} new${totalUpdated ? `, ${totalUpdated} updated` : ""}${totalDateChanges ? `, ${totalDateChanges} date change${totalDateChanges === 1 ? "" : "s"}` : ""}`
                : `Synced ${totalScanned} emails · everything is up to date`
          );
          if ((d.added ?? 0) > 0 || (d.updated ?? 0) > 0 || batches === 1) {
            await loadAll();
          }
        }

        if (stopSyncRef.current && hasMore) {
          setSyncResume({ accountIndex, pageToken });
          setStatusMsg(`Paused after ${totalScanned} emails. Tap Resume anytime.`);
        } else {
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
      setUserMenuOpen(false);
      setActiveAccountEmail(acct.email);
      setMailAccountId(acct.id);
      setMailItems([]);
      setMailNextToken(null);
      setMailLoadedOnce(false);
      setStatusMsg("");
      setSyncError(null);
      setNeedsReconnect(Boolean(acct.needs_reconnect));
      await Promise.all([loadAll(acct.email), loadWorkDone(chartRange, chartValue, acct.email)]);
      if (tab === "mail") void loadMail({ reset: true, accountId: acct.id });
    },
    [loadAll, loadWorkDone, chartRange, chartValue, tab, loadMail]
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

  useEffect(() => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => undefined);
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
          if (latest === 0) await syncGmail(undefined, primary.email);
        }
      })();
    }

    const timer = setInterval(() => void checkAlerts(), 30_000);
    return () => {
      clearInterval(timer);
      if ("serviceWorker" in navigator) navigator.serviceWorker.removeEventListener("message", onSwMessage);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!userMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (avatarWrapRef.current && !avatarWrapRef.current.contains(e.target as Node)) setUserMenuOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [userMenuOpen]);

  useEffect(() => {
    if (!pendingFocusId || reminders.length === 0) return;
    const match = reminders.find((r) => r.id === pendingFocusId);
    if (!match) return;
    setTab(match.needsReview ? "review" : match.status === "DONE" ? "done" : "today");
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
    if (drawerOpen) void loadWorkDone(chartRange, chartValue);
  }, [drawerOpen, chartRange, chartValue, loadWorkDone]);

  useEffect(() => {
    if (tab === "mail" && !mailLoadedOnce && !mailLoading) void loadMail({ reset: true });
  }, [tab, mailLoadedOnce, mailLoading, loadMail]);

  useEffect(() => {
    if (dark) document.documentElement.setAttribute("data-theme", "dark");
    else document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
    const themeHex = dark ? "#0D1526" : "#FFFFFF";
    const metas = document.querySelectorAll('meta[name="theme-color"]');
    if (metas.length > 0) metas.forEach((m) => m.setAttribute("content", themeHex));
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

  async function patchReminder(id: number, action: "done" | "snooze_1h" | "reopen" | "confirm_task" | "not_deadline" | "not_important") {
    const targetTitle = reminders.find((r) => r.id === id)?.title ?? "item";
    const res = await fetch(`/api/reminders/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action })
    });
    if (!res.ok) return;
    if (action === "not_deadline" || action === "not_important") {
      const data = (await res.json()) as { senderKey?: string; senderDisplay?: string; rejectCount?: number; suggestMute?: boolean };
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
    }
    setToasts((prev) => prev.filter((t) => t.reminderId !== id));
    await Promise.all([loadAll(), loadWorkDone(chartRange, chartValue)]);
  }

  async function cleanupNoise() {
    setStatusMsg("Cleaning up non-work / newsletter items…");
    const res = await fetch("/api/reminders/cleanup", { method: "POST" });
    if (res.ok) {
      const d = (await res.json()) as { dismissed?: number; movedToReview?: number; reclassified?: number };
      setStatusMsg(
        `Cleaned up: ${d.dismissed ?? 0} removed as noise, ${d.movedToReview ?? 0} moved to Needs review, ${d.reclassified ?? 0} re-categorized.`
      );
      await Promise.all([loadAll(), loadWorkDone(chartRange, chartValue)]);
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
      await Promise.all([loadAll(), loadWorkDone(chartRange, chartValue)]);
    }
  }

  async function removeReminder(id: number) {
    const res = await fetch(`/api/reminders/${id}`, { method: "DELETE" });
    if (!res.ok) return;
    setToasts((prev) => prev.filter((t) => t.reminderId !== id));
    if (selectedReminderId === id) setSelectedReminderId(null);
    await Promise.all([loadAll(), loadWorkDone(chartRange, chartValue)]);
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
    await Promise.all([loadAll(), loadWorkDone(chartRange, chartValue)]);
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
  const weekEnd = todayStart + 7 * DAY_MS;
  const todayYmd = formatYmdInZone(now, timeZone);

  const reviewItems = reminders
    .filter((r) => r.status === "ACTIVE" && r.needsReview)
    .sort((a, b) => a.deadlineMillis - b.deadlineMillis);

  const confirmedActive = reminders.filter(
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
  );

  const securityAlerts = confirmedActive
    .filter((r) => getCategoryGroup(r.taskCategory, r.title, r.subject, r.sourceSentence) === "security")
    .sort((a, b) => b.deadlineMillis - a.deadlineMillis);

  const nonSecurityActive = mergeDuplicateItems(
    confirmedActive.filter((r) => getCategoryGroup(r.taskCategory, r.title, r.subject, r.sourceSentence) !== "security")
  );

  const filteredActive =
    studentTag === "ALL"
      ? nonSecurityActive
      : nonSecurityActive.filter((r) => matchesStudentTag(r, studentTag));

  const overdueList = filteredActive
    .filter((r) => r.deadlineMillis < todayStart || (r.hasTime && r.deadlineMillis < now))
    .sort((a, b) => a.deadlineMillis - b.deadlineMillis);

  const dueTodayList = filteredActive
    .filter((r) => !overdueList.some((o) => o.id === r.id) && formatYmdInZone(r.deadlineMillis, timeZone) === todayYmd)
    .sort((a, b) => a.deadlineMillis - b.deadlineMillis);

  const thisWeekList = filteredActive
    .filter(
      (r) =>
        !overdueList.some((o) => o.id === r.id) &&
        !dueTodayList.some((t) => t.id === r.id) &&
        r.deadlineMillis < weekEnd
    )
    .sort((a, b) => a.deadlineMillis - b.deadlineMillis);

  const laterList = filteredActive
    .filter((r) => r.deadlineMillis >= weekEnd)
    .sort((a, b) => a.deadlineMillis - b.deadlineMillis);

  const billsList = nonSecurityActive
    .filter((r) => getCategoryGroup(r.taskCategory, r.title, r.subject, r.sourceSentence) === "billing")
    .sort((a, b) => a.deadlineMillis - b.deadlineMillis);

  const doneList = reminders
    .filter((r) => r.status === "DONE")
    .sort((a, b) => (b.completedAtMillis || b.deadlineMillis) - (a.completedAtMillis || a.deadlineMillis));

  const dateChangedItems = confirmedActive
    .filter((r) => r.deadlineChangedAt > 0 && r.previousDeadlineMillis > 0)
    .sort((a, b) => b.deadlineChangedAt - a.deadlineChangedAt);

  // Pick next upcoming deadline today (or earliest upcoming if none due later today) for the navy hero card.
  const heroReminder =
    dueTodayList[0] ??
    overdueList[0] ??
    thisWeekList[0] ??
    null;

  // Exclude hero card from duplicate row display right below it on Today.
  const todayOverdueRows = heroReminder ? overdueList.filter((r) => r.id !== heroReminder.id) : overdueList;
  const todayDueRows = heroReminder ? dueTodayList.filter((r) => r.id !== heroReminder.id) : dueTodayList;
  const todayWeekRows = heroReminder ? thisWeekList.filter((r) => r.id !== heroReminder.id) : thisWeekList;

  // Workload warning when 3+ tasks fall on the same day.
  const dayCounts = new Map<string, number>();
  for (const r of filteredActive) {
    const k = formatYmdInZone(r.deadlineMillis, timeZone);
    dayCounts.set(k, (dayCounts.get(k) ?? 0) + 1);
  }
  const crowdedDay = Array.from(dayCounts.entries())
    .filter(([k, c]) => c >= 3 && k >= todayYmd)
    .sort((a, b) => a[0].localeCompare(b[0]))[0] ?? null;

  const unreadCount = notifications.filter((n) => !n.isRead).length;
  const selectedReminder = selectedReminderId ? reminders.find((r) => r.id === selectedReminderId) ?? null : null;

  const activeAccountObj =
    accounts.find((a) => a.email.toLowerCase() === activeAccountEmail.toLowerCase()) ??
    accounts.find((a) => a.is_primary) ??
    null;
  const activeDisplayName = activeAccountObj?.display_name || user.displayName || activeAccountEmail;
  const activeInitial = emailInitial(activeDisplayName, activeAccountEmail || user.email);
  const activeAvatarColor = colorIntToHex(activeAccountObj?.color);
  const isViewingPrimary = activeAccountEmail.toLowerCase() === user.email.toLowerCase();

  // Concise single-sentence summary replacing the 4 large count cards.
  const summaryParts: string[] = [];
  if (overdueList.length > 0) summaryParts.push(`${overdueList.length} overdue`);
  summaryParts.push(`${dueTodayList.length} due today`);
  const summaryLine = `${summaryParts.join(", ")}. ${fmtLastSynced(lastSyncedAt, now)}`;

  if (accountsLoaded && accounts.length === 0 && !skipGmailPrompt) {
    return <ConsentGate user={user} onSkip={() => setSkipGmailPrompt(true)} onSignOut={() => void signOut()} />;
  }

  const pageHeading: Record<TabKey, string> = {
    today: isMobile ? "Today" : fmtTodayHeader(now, timeZone),
    upcoming: "Upcoming",
    review: reviewItems.length > 0 ? `Needs review (${reviewItems.length})` : "Needs review",
    bills: "Bills & bookings",
    done: "Completed",
    notifications: "Alerts",
    mail: "All mail"
  };

  function handleOpenMail(r: ReminderDTO) {
    void openMailViewer(r.sourceType, r.sourceId, r.externalId, r.subject || r.title, r.id);
  }

  const activeToast = toasts[0] ?? null;
  const extraToastCount = Math.max(0, toasts.length - 1);

  return (
    <div className="app">
      {/* Crisp desktop left sidebar matching mockup */}
      <aside className="sidebar">
        <div className="brand">MailMind</div>

        <nav className="nav-list" aria-label="Main navigation">
          <button type="button" className={`nav-btn ${tab === "today" ? "active" : ""}`} onClick={() => setTab("today")}>
            Today
          </button>
          <button type="button" className={`nav-btn ${tab === "upcoming" ? "active" : ""}`} onClick={() => setTab("upcoming")}>
            Upcoming
          </button>
          <button type="button" className={`nav-btn ${tab === "review" ? "active" : ""}`} onClick={() => setTab("review")}>
            Needs review {reviewItems.length > 0 && <span className="nav-count">({reviewItems.length})</span>}
          </button>
          <button type="button" className={`nav-btn ${tab === "bills" ? "active" : ""}`} onClick={() => setTab("bills")}>
            Bills {billsList.length > 0 && <span className="nav-badge">{billsList.length}</span>}
          </button>
          <button type="button" className={`nav-btn ${tab === "done" ? "active" : ""}`} onClick={() => setTab("done")}>
            Completed
          </button>
          <button type="button" className={`nav-btn ${tab === "mail" ? "active" : ""}`} onClick={() => setTab("mail")}>
            All mail
          </button>
        </nav>

        <button type="button" className="add-cta" onClick={() => setAddOpen(true)}>
          Add reminder
        </button>

        <div className="spacer" />

        <div className="sidebar-utils">
          <button type="button" className={`nav-btn subtle ${tab === "notifications" ? "active" : ""}`} onClick={() => setTab("notifications")}>
            Alerts {unreadCount > 0 && <span className="nav-badge red">{unreadCount}</span>}
          </button>
          <button type="button" className="nav-btn subtle" onClick={() => setDrawerOpen(true)}>
            Work Done chart
          </button>
          <button type="button" className="nav-btn subtle" disabled={syncing} onClick={() => void syncGmail()}>
            {syncing ? "Syncing…" : "Sync Gmail"}
          </button>
          <button type="button" className="nav-btn subtle" onClick={() => void cleanupNoise()}>
            Clean up noise
          </button>
        </div>
      </aside>

      <div className="main">
        <div className={`workspace ${tab === "today" ? "with-rail" : ""}`}>
          <main className="content-col">
            {/* Header row */}
            <header className="page-header">
              <div>
                <h1 className="page-h1">{pageHeading[tab]}</h1>
                {tab === "today" && <p className="summary-line">{summaryLine}</p>}
                {tab === "upcoming" && (
                  <p className="summary-line">
                    {thisWeekList.length} this week, {laterList.length} later · {timeZone}
                  </p>
                )}
                {tab === "review" && (
                  <p className="summary-line">
                    Low-confidence emails stay here and never trigger alerts until you confirm them.
                  </p>
                )}
              </div>

              <div className="avatar-wrap" ref={avatarWrapRef}>
                <button
                  type="button"
                  className="avatar-btn"
                  style={{ background: activeAvatarColor, borderColor: activeAvatarColor, color: "#FFFFFF" }}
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
                        return (
                          <div
                            key={acct.id}
                            className={`acct-row ${isCurrent ? "active" : ""}`}
                            role="menuitem"
                            onClick={() => void switchAccount(acct)}
                          >
                            <span className="acct-dot" style={{ background: colorIntToHex(acct.color) }}>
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
                                onClick={(e) => { e.stopPropagation(); void unlinkAccount(acct); }}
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
                        onClick={() => { setUserMenuOpen(false); setAddAccountConsentOpen(true); }}
                      >
                        {accounts.length === 0 ? "+ Connect Gmail" : "+ Add another Google account"}
                      </button>
                    </div>
                    <div className="menu-sep" />
                    <button type="button" className="menu-item" disabled={syncing} onClick={() => { setUserMenuOpen(false); void syncGmail(); }}>
                      <span>Sync this account</span>
                    </button>
                    <button type="button" className="menu-item" disabled={syncing} onClick={() => { setUserMenuOpen(false); void syncGmail(undefined, undefined, true); }}>
                      <span>Repair times &amp; re-scan</span>
                    </button>
                    <button type="button" className="menu-item" onClick={() => { setUserMenuOpen(false); void cleanupNoise(); }}>
                      <span>Clean up noise</span>
                    </button>
                    <button type="button" className="menu-item" onClick={() => { setUserMenuOpen(false); setSenderRulesOpen(true); void loadSenderRules(); }}>
                      <span>Sender rules</span><span>{senderRules.length}</span>
                    </button>
                    <button type="button" className="menu-item" onClick={() => { setUserMenuOpen(false); setDrawerOpen(true); }}>
                      <span>Work Done chart</span>
                    </button>
                    <button type="button" className="menu-item" onClick={() => { setUserMenuOpen(false); setDark((d) => !d); }}>
                      <span>{dark ? "Light mode" : "Dark mode"}</span>
                    </button>
                    <button type="button" className="menu-item" onClick={() => { setNotifSettingsOpen(true); setUserMenuOpen(false); }}>
                      <span>Notification settings</span>
                    </button>
                    <div className="menu-sep" />
                    <button type="button" className="menu-item danger" onClick={() => void signOut()}>Sign out</button>
                    <button type="button" className="menu-item danger" onClick={() => { setUserMenuOpen(false); void deleteAccount(); }}>
                      Delete account &amp; data
                    </button>
                  </div>
                )}
              </div>
            </header>

            {undoDismiss && (
              <div className="sync-banner" role="status">
                <span>Marked <strong>{undoDismiss.title}</strong> as not important.</span>
                <div className="sync-banner-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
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

            {/* Mute suggestion banner after 2 "Not important" taps on same sender */}
            {muteSuggestion && (
              <div className="sync-banner info" role="status">
                <span>
                  You dismissed <strong>{muteSuggestion.senderDisplay}</strong> {muteSuggestion.count} times. Mute future mail from this sender?
                </span>
                <div className="sync-banner-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void saveSenderRule(muteSuggestion.senderKey, "MUTE")}
                  >
                    Mute sender
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setMuteSuggestion(null)}>
                    Keep
                  </button>
                </div>
              </div>
            )}

            {/* Security alerts strip (real warnings only; OTPs always skipped) */}
            {securityAlerts.length > 0 && (tab === "today" || tab === "notifications") && (
              <section className="security-strip" aria-label="Security Alerts">
                <div className="security-strip-head">
                  <span>Security alert ({securityAlerts.length})</span>
                  <span>Review &amp; ignore if recognized</span>
                </div>
                {securityAlerts.slice(0, 2).map((s) => (
                  <div key={s.id} className="security-row">
                    <div style={{ flex: 1, minWidth: 160 }}>
                      <div className="security-row-title">{s.title}</div>
                      <div className="security-row-meta">
                        {s.sender} · {fmtDateOrDateTime(s.deadlineMillis, s.hasTime, timeZone)}
                      </div>
                    </div>
                    <div className="sync-banner-actions">
                      <button type="button" className="btn btn-sm" onClick={() => handleOpenMail(s)}>
                        Open mail
                      </button>
                      <button type="button" className="btn btn-danger-ghost btn-sm" onClick={() => void removeReminder(s.id)}>
                        I recognize this
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            )}

            {/* Sync error / progress banners */}
            {syncError && (
              <div className="sync-banner error" role="alert">
                <span>{syncError}</span>
                <div className="sync-banner-actions">
                  {(syncErrorCode === "gmail_api_disabled" || syncErrorCode === "gmail_api_forbidden") && (
                    <a className="btn btn-primary btn-sm" href={GMAIL_API_LIBRARY_URL} target="_blank" rel="noopener noreferrer">
                      Enable Gmail API
                    </a>
                  )}
                  {(needsReconnect || syncErrorCode === "gmail_api_forbidden" || syncErrorCode === "gmail_scope_missing") && (
                    <a className="btn btn-primary btn-sm" href={`/api/auth/google?mode=gmail&hint=${encodeURIComponent(activeAccountEmail)}`}>
                      Reconnect
                    </a>
                  )}
                  {syncResume ? (
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void syncGmail(syncResume)} disabled={syncing}>
                      Continue sync
                    </button>
                  ) : (
                    <button type="button" className="btn btn-sm" onClick={() => void syncGmail()} disabled={syncing}>
                      Retry
                    </button>
                  )}
                </div>
              </div>
            )}

            {!syncError && (syncing || statusMsg) && (
              <div className="sync-banner">
                <div className="sync-banner-body">
                  <span>{statusMsg}</span>
                  {syncing && syncProgress && (
                    <div className="sync-progress-track">
                      <div
                        className="sync-progress-fill"
                        style={{
                          width: syncProgress.estimated > 0
                            ? `${Math.min(98, Math.max(4, Math.round((syncProgress.scanned / syncProgress.estimated) * 100)))}%`
                            : "22%"
                        }}
                      />
                    </div>
                  )}
                </div>
                <div className="sync-banner-actions">
                  {syncing && <button type="button" className="btn btn-sm" onClick={() => { stopSyncRef.current = true; }}>Stop</button>}
                  {!syncing && syncResume && (
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void syncGmail(syncResume)}>Resume</button>
                  )}
                  {!syncing && !syncResume && (
                    <button type="button" className="icon-close" aria-label="Dismiss status" onClick={() => setStatusMsg("")}>&times;</button>
                  )}
                </div>
              </div>
            )}

            {/* Student mode quick filters on Today & Upcoming */}
            {(tab === "today" || tab === "upcoming") && nonSecurityActive.length > 0 && (
              <div className="filter-chips" role="tablist" aria-label="Filter deadlines">
                {STUDENT_TAGS.map((chip) => (
                  <button
                    key={chip.key}
                    type="button"
                    role="tab"
                    aria-selected={studentTag === chip.key}
                    className={`filter-chip ${studentTag === chip.key ? "active" : ""}`}
                    onClick={() => setStudentTag(chip.key)}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            )}

            {/* Workload warning banner */}
            {(tab === "today" || tab === "upcoming") && crowdedDay && (
              <div className="workload-note">
                Heads up: <strong>{crowdedDay[1]} deadlines</strong> fall on {fmtShortDate(new Date(`${crowdedDay[0]}T12:00:00Z`).getTime(), "UTC")}. Plan ahead.
              </div>
            )}

            {/* ===== TAB: TODAY ===== */}
            {tab === "today" && (
              <>
                {heroReminder ? (
                  <NextDeadlineHero
                    reminder={heroReminder}
                    now={now}
                    timeZone={timeZone}
                    isMobile={isMobile}
                    onMarkDone={(id) => void patchReminder(id, "done")}
                    onSnooze={(id) => void patchReminder(id, "snooze_1h")}
                    onNotImportant={(id) => void patchReminder(id, "not_important")}
                    onOpenMail={handleOpenMail}
                    onSelect={(r) => setSelectedReminderId(r.id)}
                  />
                ) : (
                  <div className="empty-calm">
                    <h3>{syncing ? "Scanning your Gmail…" : "No upcoming deadlines"}</h3>
                    <p>
                      {syncing
                        ? "Finding assignments, exams, placements, and bills with clear dates."
                        : "Sync Gmail to find deadlines, or add one manually."}
                    </p>
                    <div className="empty-actions">
                      <button type="button" className="btn btn-primary" disabled={syncing} onClick={() => void syncGmail()}>
                        {syncing ? "Syncing…" : "Sync Gmail"}
                      </button>
                      <button type="button" className="btn" onClick={() => setAddOpen(true)}>
                        Add reminder
                      </button>
                    </div>
                  </div>
                )}

                {todayOverdueRows.length > 0 && (
                  <section className="section-block">
                    <h3 className="section-heading">Overdue</h3>
                    <div className="rows-list">
                      {todayOverdueRows.map((r) => (
                        <ReminderRow
                          key={r.id}
                          reminder={r}
                          now={now}
                          timeZone={timeZone}
                          primaryEmail={user.email}
                          highlighted={highlightedId === r.id}
                          onSelect={(item) => setSelectedReminderId(item.id)}
                          onDone={(id) => void patchReminder(id, "done")}
                          onNotImportant={(id) => void patchReminder(id, "not_important")}
                        />
                      ))}
                    </div>
                  </section>
                )}

                {todayDueRows.length > 0 && (
                  <section className="section-block">
                    <h3 className="section-heading">Due today</h3>
                    <div className="rows-list">
                      {todayDueRows.map((r) => (
                        <ReminderRow
                          key={r.id}
                          reminder={r}
                          now={now}
                          timeZone={timeZone}
                          primaryEmail={user.email}
                          highlighted={highlightedId === r.id}
                          onSelect={(item) => setSelectedReminderId(item.id)}
                          onDone={(id) => void patchReminder(id, "done")}
                          onNotImportant={(id) => void patchReminder(id, "not_important")}
                        />
                      ))}
                    </div>
                  </section>
                )}

                {todayWeekRows.length > 0 && (
                  <section className="section-block">
                    <h3 className="section-heading">This week</h3>
                    <div className="rows-list">
                      {todayWeekRows.map((r) => (
                        <ReminderRow
                          key={r.id}
                          reminder={r}
                          now={now}
                          timeZone={timeZone}
                          primaryEmail={user.email}
                          highlighted={highlightedId === r.id}
                          onSelect={(item) => setSelectedReminderId(item.id)}
                          onDone={(id) => void patchReminder(id, "done")}
                          onNotImportant={(id) => void patchReminder(id, "not_important")}
                        />
                      ))}
                    </div>
                  </section>
                )}
              </>
            )}

            {/* ===== TAB: UPCOMING ===== */}
            {tab === "upcoming" && (
              filteredActive.length === 0 ? (
                <div className="empty-calm">
                  <h3>No upcoming deadlines</h3>
                  <p>Sync Gmail to find deadlines, or switch the filter back to All.</p>
                  <div className="empty-actions">
                    {studentTag !== "ALL" && (
                      <button type="button" className="btn btn-primary" onClick={() => setStudentTag("ALL")}>
                        Show all
                      </button>
                    )}
                    <button type="button" className="btn" disabled={syncing} onClick={() => void syncGmail()}>
                      Sync Gmail
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {thisWeekList.length > 0 && (
                    <section className="section-block">
                      <h3 className="section-heading">This week</h3>
                      <div className="rows-list">
                        {thisWeekList.map((r) => (
                          <ReminderRow
                            key={r.id}
                            reminder={r}
                            now={now}
                            timeZone={timeZone}
                            primaryEmail={user.email}
                            highlighted={highlightedId === r.id}
                            onSelect={(item) => setSelectedReminderId(item.id)}
                            onDone={(id) => void patchReminder(id, "done")}
                          />
                        ))}
                      </div>
                    </section>
                  )}
                  {laterList.length > 0 && (
                    <section className="section-block">
                      <h3 className="section-heading">Later</h3>
                      <div className="rows-list">
                        {laterList.map((r) => (
                          <ReminderRow
                            key={r.id}
                            reminder={r}
                            now={now}
                            timeZone={timeZone}
                            primaryEmail={user.email}
                            highlighted={highlightedId === r.id}
                            onSelect={(item) => setSelectedReminderId(item.id)}
                            onDone={(id) => void patchReminder(id, "done")}
                          />
                        ))}
                      </div>
                    </section>
                  )}
                </>
              )
            )}

            {/* ===== TAB: NEEDS REVIEW ===== */}
            {tab === "review" && (
              reviewItems.length === 0 ? (
                <div className="empty-calm">
                  <h3>Nothing needs review</h3>
                  <p>Promotions, newsletters, and ambiguous dates are kept out of your Today view automatically.</p>
                </div>
              ) : (
                <div className="review-list">
                  {reviewItems.map((item) => (
                    <div key={item.id} className="review-card">
                      <div className="review-card-top">
                        <div>
                          <div className="review-card-title">{item.title}</div>
                          <div className="review-card-meta">
                            {item.sender || item.sourceId} · {fmtDateOrDateTime(item.deadlineMillis, item.hasTime, timeZone)} · {item.confidence}% confidence
                          </div>
                        </div>
                        <button type="button" className="rail-link" onClick={() => setSelectedReminderId(item.id)}>
                          Details
                        </button>
                      </div>
                      <p className="review-reason">{item.reviewReason || "Uncertain deadline — please confirm."}</p>
                      {item.sourceSentence && (
                        <p className="review-quote">&ldquo;{cleanDisplayText(item.sourceSentence)}&rdquo;</p>
                      )}
                      {aiSuggestionMap[item.id] && (
                        <div className="detail-callout">{aiSuggestionMap[item.id]}</div>
                      )}
                      <div className="review-card-actions">
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => void patchReminder(item.id, "confirm_task")}>
                          This is a task
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => void patchReminder(item.id, "not_important")}>
                          Not important
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => handleOpenMail(item)}>
                          Open mail
                        </button>
                        {aiConfigured && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              if (!aiConsent) {
                                const ok = window.confirm(
                                  "Send only this item's short subject and OTP/phone-redacted snippet to the server AI model for a suggestion?"
                                );
                                if (!ok) return;
                                void runOptionalAiTriage(item, true);
                              } else {
                                void runOptionalAiTriage(item, false);
                              }
                            }}
                          >
                            Ask AI
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )
            )}

            {/* ===== TAB: BILLS ===== */}
            {tab === "bills" && (
              billsList.length === 0 ? (
                <div className="empty-calm">
                  <h3>No bills or bookings</h3>
                  <p>Confirmed e-bills, payments with amounts, deliveries, and travel bookings appear here.</p>
                </div>
              ) : (
                <div className="rows-list">
                  {billsList.map((r) => (
                    <ReminderRow
                      key={r.id}
                      reminder={r}
                      now={now}
                      timeZone={timeZone}
                      primaryEmail={user.email}
                      highlighted={highlightedId === r.id}
                      onSelect={(item) => setSelectedReminderId(item.id)}
                      onDone={(id) => void patchReminder(id, "done")}
                      onNotImportant={(id) => void patchReminder(id, "not_important")}
                    />
                  ))}
                </div>
              )
            )}

            {/* ===== TAB: COMPLETED ===== */}
            {tab === "done" && (
              doneList.length === 0 ? (
                <div className="empty-calm">
                  <h3>No completed tasks yet</h3>
                  <p>Mark a deadline Done to track your progress in the Work Done chart.</p>
                </div>
              ) : (
                <div className="rows-list">
                  {doneList.map((r) => (
                    <ReminderRow
                      key={r.id}
                      reminder={r}
                      now={now}
                      timeZone={timeZone}
                      primaryEmail={user.email}
                      highlighted={highlightedId === r.id}
                      onSelect={(item) => setSelectedReminderId(item.id)}
                      onDone={(id) => void patchReminder(id, "done")}
                      onReopen={(id) => void patchReminder(id, "reopen")}
                    />
                  ))}
                </div>
              )
            )}

            {/* ===== TAB: ALERTS ===== */}
            {tab === "notifications" && (
              <>
                {notifications.length > 0 && (
                  <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 10 }}>
                    <button type="button" className="btn btn-sm" onClick={() => void markAllRead()}>
                      Mark all read
                    </button>
                  </div>
                )}
                {notifications.length === 0 ? (
                  <div className="empty-calm">
                    <h3>No alerts right now</h3>
                    <p>Alerts for due-today tasks, day-before bills/bookings, and overdue payments appear here.</p>
                  </div>
                ) : (
                  <div className="rows-list">
                    {notifications.map((n) => {
                      const linked = n.reminderId ? reminders.find((r) => r.id === n.reminderId) : undefined;
                      const isSec = isSecurityAlertText(linked?.taskCategory ?? "IMPORTANT_WORK", n.title, linked?.subject ?? "");
                      const sub = !isSec && isDayBeforeAlertCandidate(linked?.taskCategory ?? "IMPORTANT_WORK", n.title, linked?.subject ?? "")
                        ? getBillingSubLabel(n.title, linked?.subject ?? "")
                        : "Alert";
                      return (
                        <div
                          key={n.id}
                          className={`alert-item ${n.isRead ? "" : "unread"}`}
                          onClick={() => { if (n.reminderId) setSelectedReminderId(n.reminderId); }}
                        >
                          <div className="alert-item-top">
                            <span className={`tag ${isSec || n.deadlineMillis < todayStart ? "HIGH" : "cat"}`}>
                              {isSec ? "Security" : n.kind === "FOLLOWUP" ? "Follow-up" : sub}
                            </span>
                            <span className="alert-time">{fmtDateOrDateTime(n.firedAtMillis, true, timeZone)}</span>
                          </div>
                          <div className="task-title">{n.title}</div>
                          <div className="task-meta">{n.message}</div>
                          {n.reminderId && (
                            <div className="alert-actions" onClick={(e) => e.stopPropagation()}>
                              <button type="button" className="btn btn-sm btn-primary" onClick={() => void patchReminder(n.reminderId!, "done")}>
                                Mark done
                              </button>
                              <button type="button" className="btn btn-sm" onClick={() => void patchReminder(n.reminderId!, "snooze_1h")}>
                                Snooze 1h
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}

            {/* ===== TAB: ALL MAIL ===== */}
            {tab === "mail" && (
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
                  <button type="submit" className="btn btn-primary btn-sm" disabled={mailLoading}>
                    {mailLoading ? "Loading…" : "Search"}
                  </button>
                </form>

                {mailError && (
                  <div className="sync-banner error" role="alert">
                    <span>{mailError}</span>
                    <div className="sync-banner-actions">
                      <a
                        className="btn btn-primary btn-sm"
                        href={`/api/auth/google?mode=gmail&hint=${encodeURIComponent(activeAccountEmail)}`}
                      >
                        Reconnect
                      </a>
                      <button type="button" className="btn btn-sm" onClick={() => void loadMail({ reset: true })}>
                        Retry
                      </button>
                    </div>
                  </div>
                )}

                {mailItems.length > 0 && (
                  <div className="mail-count">
                    Showing {mailItems.length} of ~{Math.max(mailEstimate, mailItems.length)} email{mailItems.length === 1 ? "" : "s"}
                  </div>
                )}

                <div className="mail-list">
                  {mailLoading && mailItems.length === 0 ? (
                    <div className="empty-calm"><h3>Loading Gmail…</h3><p>Fetching your messages live.</p></div>
                  ) : mailItems.length === 0 ? (
                    <div className="empty-calm"><h3>No emails found</h3><p>Try clearing your search filter.</p></div>
                  ) : (
                    mailItems.map((m) => {
                      const badges = m.labels.filter((l) => DISPLAY_LABELS.has(l)).slice(0, 3);
                      return (
                        <div key={`${m.accountEmail}:${m.externalId}`} className="mail-row">
                          <div className="mail-row-head">
                            <div className="mail-row-subject">{m.subject}</div>
                            <div className="mail-row-date">{fmtDateOrDateTime(m.receivedAtMillis, true, timeZone)}</div>
                          </div>
                          <div className="task-meta">From: {m.sender || m.accountEmail}</div>
                          {m.snippet && <div className="mail-row-snippet">{cleanDisplayText(m.snippet)}</div>}
                          <div className="mail-row-foot">
                            {badges.map((lbl) => (
                              <span key={lbl} className="tag src">{formatGmailLabel(lbl)}</span>
                            ))}
                            {m.reminderId && (
                              <button type="button" className="btn btn-sm" onClick={() => setSelectedReminderId(m.reminderId!)}>
                                View deadline
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn btn-primary btn-sm push"
                              onClick={() => void openMailViewer("EMAIL", m.accountEmail, m.externalId, m.subject, m.reminderId ?? undefined)}
                            >
                              Open mail
                            </button>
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
            )}
          </main>

          {/* Desktop right rail matching mockup */}
          {tab === "today" && (
            <RightRailPanels
              reviewItems={reviewItems}
              dateChangedItems={dateChangedItems}
              timeZone={timeZone}
              onConfirmTask={(id) => void patchReminder(id, "confirm_task")}
              onNotDeadline={(id) => void patchReminder(id, "not_important")}
              onOpenMail={handleOpenMail}
              onSeeAllReview={() => setTab("review")}
            />
          )}
        </div>
      </div>

      {/* Mobile floating add button + 4-item bottom nav matching mockup */}
      <button
        type="button"
        className="mobile-fab"
        aria-label="Add reminder"
        onClick={() => setAddOpen(true)}
      >
        +
      </button>

      <nav className="bottom-nav" aria-label="Mobile navigation">
        <button type="button" className={`bnav-btn ${tab === "today" ? "active" : ""}`} onClick={() => setTab("today")}>
          Today
        </button>
        <button type="button" className={`bnav-btn ${tab === "upcoming" ? "active" : ""}`} onClick={() => setTab("upcoming")}>
          Upcoming
        </button>
        <button type="button" className={`bnav-btn ${tab === "review" ? "active" : ""}`} onClick={() => setTab("review")}>
          Review{reviewItems.length > 0 ? ` (${reviewItems.length})` : ""}
        </button>
        <button type="button" className={`bnav-btn ${moreOpen || ["bills", "done", "mail", "notifications"].includes(tab) ? "active" : ""}`} onClick={() => setMoreOpen(true)}>
          More
        </button>
      </nav>

      {/* Slide-over detail panel (desktop) / bottom sheet (mobile) */}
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
          onRemove={(id) => void removeReminder(id)}
          onOpenMail={handleOpenMail}
          onSaveDate={saveReminderDate}
          onSenderRule={(s, rule) => void saveSenderRule(s, rule)}
        />
      )}

      {/* Heads-up toast */}
      {activeToast && (
        <div className="wa-stack" role="status" aria-live="polite">
          <div
            className="wa-toast"
            onClick={() => {
              if (activeToast.reminderId) setSelectedReminderId(activeToast.reminderId);
              setToasts((prev) => prev.filter((x) => x.id !== activeToast.id));
            }}
            style={{ cursor: activeToast.reminderId ? "pointer" : "default" }}
          >
            <div className="wa-toast-head">
              <div className="wa-toast-kicker">
                MailMind · {activeToast.kind === "FOLLOWUP" ? "Completed?" : activeToast.kind === "MORNING" ? "Morning" : "Due"}
              </div>
              <button
                type="button"
                className="icon-close"
                aria-label="Dismiss notification"
                onClick={(e) => { e.stopPropagation(); setToasts((prev) => prev.filter((x) => x.id !== activeToast.id)); }}
              >
                &times;
              </button>
            </div>
            <div className="wa-toast-title">{activeToast.title}</div>
            <div className="wa-toast-msg">{activeToast.message}</div>
            {activeToast.reminderId && (
              <div className="wa-toast-actions" onClick={(e) => e.stopPropagation()}>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => void patchReminder(activeToast.reminderId!, "done")}>
                  Done
                </button>
                <button type="button" className="btn btn-sm" onClick={() => void patchReminder(activeToast.reminderId!, "snooze_1h")}>
                  +1h
                </button>
                {extraToastCount > 0 && (
                  <button type="button" className="btn btn-sm push" onClick={() => { setTab("notifications"); setToasts([]); }}>
                    +{extraToastCount} more
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <WorkDoneDrawer
        open={drawerOpen}
        allDoneCount={doneList.length}
        chartRange={chartRange}
        chartValue={chartValue}
        workDone={workDone}
        timeZone={timeZone}
        onClose={() => setDrawerOpen(false)}
        onChangeRange={(r) => {
          setChartRange(r);
          const nowStr = toYmdWithOffset(Date.now(), tzOffset, timeZone);
          setChartValue(r === "day" ? nowStr : r === "month" ? nowStr.slice(0, 7) : nowStr.slice(0, 4));
        }}
        onChangeValue={setChartValue}
        onDone={(id) => void patchReminder(id, "done")}
        onReopen={(id) => void patchReminder(id, "reopen")}
        onRemove={(id) => void removeReminder(id)}
      />

      <MailViewerModal
        mailDetail={mailDetail}
        timeZone={timeZone}
        isMobile={isMobile}
        onClose={() => setMailDetail(null)}
        onMarkDone={(id) => void patchReminder(id, "done")}
        onSenderRule={(s, rule) => void saveSenderRule(s, rule)}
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
      />

      <AddAccountConsentModal
        open={addAccountConsentOpen}
        onClose={() => setAddAccountConsentOpen(false)}
      />

      <AddReminderModal
        open={addOpen}
        timeZone={timeZone}
        onClose={() => setAddOpen(false)}
        onSave={saveManualReminder}
      />

      <MoreSheet
        open={moreOpen}
        accounts={accounts}
        activeAccountEmail={activeAccountEmail}
        unreadCount={unreadCount}
        doneCount={doneList.length}
        billsCount={billsList.length}
        dark={dark}
        syncing={syncing}
        onClose={() => setMoreOpen(false)}
        onSwitchAccount={(acct) => void switchAccount(acct)}
        onAddAccount={() => setAddAccountConsentOpen(true)}
        onNavigate={(nextTab) => setTab(nextTab)}
        onOpenChart={() => setDrawerOpen(true)}
        onOpenRules={() => { setSenderRulesOpen(true); void loadSenderRules(); }}
        onSync={() => void syncGmail()}
        onToggleDark={() => setDark((d) => !d)}
        onEnableAlerts={() => setNotifSettingsOpen(true)}
        onSignOut={() => void signOut()}
        onDeleteAccount={() => void deleteAccount()}
      />
    </div>
  );
}
