export type Priority = "HIGH" | "MEDIUM" | "LOW";
export type ReminderStatus = "ACTIVE" | "DONE" | "DISMISSED";
export type TaskCategory =
  | "ASSESSMENT"
  | "INTERVIEW"
  | "PAYMENT"
  | "MEETING"
  | "SECURITY"
  | "IMPORTANT_WORK";
export type SourceType = "EMAIL" | "SMS" | "MANUAL";
export type AlertKind = "MORNING" | "DUE" | "FOLLOWUP";

export interface SessionUser {
  id: string;
  email: string;
  displayName: string;
}

export interface ReminderDTO {
  id: number;
  sourceType: SourceType;
  sourceId: string;
  externalId: string;
  title: string;
  taskCategory: TaskCategory;
  sender: string;
  subject: string;
  sourceSentence: string;
  deadlineMillis: number;
  customRemindAtMillis: number;
  morningReminderEnabled: boolean;
  followupCheckEnabled: boolean;
  priority: Priority;
  score: number;
  status: ReminderStatus;
  completedAtMillis: number;
  notifiedMainAt: number;
  notifiedFollowupAt: number;
  isUnsure: boolean;
  sourceDeleted: boolean;
  createdAt: number;
}

export interface NotificationDTO {
  id: number;
  reminderId: number | null;
  kind: AlertKind;
  title: string;
  sender: string;
  sourceType: SourceType;
  priority: Priority;
  message: string;
  deadlineMillis: number;
  firedAtMillis: number;
  isRead: boolean;
}
