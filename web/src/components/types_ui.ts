export interface AccountInfo {
  id: number;
  email: string;
  display_name: string;
  color?: number;
  is_primary?: boolean;
  enabled: boolean;
  needs_reconnect: boolean;
  send_enabled?: boolean;
  last_sync_millis: string | number;
}

export interface SenderRuleItem {
  id: number;
  senderKey: string;
  rule: "MUTE" | "IMPORTANT" | "REJECT_TRACK";
  rejectCount: number;
  createdAt: number;
}

export interface MailMessageItem {
  externalId: string;
  accountEmail: string;
  sender: string;
  subject: string;
  snippet: string;
  receivedAtMillis: number;
  labels: string[];
  reminderId: number | null;
}

export interface MailAccountOption {
  id: number;
  email: string;
  displayName: string;
}

export interface MailDetailState {
  open: boolean;
  loading: boolean;
  error: string | null;
  accountEmail?: string;
  threadId?: string | null;
  rfc822MessageId?: string | null;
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

export interface WorkDoneResponse {
  range: "day" | "month" | "year";
  value: string;
  total: number;
  completed: number;
  pending: number;
  overdue: number;
  pct: number;
  allCompletedTotal: number;
  buckets: Array<{ label: string; completed: number; pending: number; overdue: number }>;
  tasks: Array<{
    id: number;
    title: string;
    taskCategory: string;
    status: string;
    deadlineMillis: number;
    completedAtMillis?: number;
  }>;
}
