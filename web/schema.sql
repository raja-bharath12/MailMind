-- Run this schema once in your Neon Postgres SQL Editor (or via psql "$DATABASE_URL" -f schema.sql).
-- Existing databases are also upgraded safely at runtime via ensureSchemaUpgrades() in src/lib/db.ts.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL DEFAULT '',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  ai_consent BOOLEAN NOT NULL DEFAULT FALSE,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS google_accounts (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  refresh_token_encrypted TEXT,
  color INTEGER NOT NULL DEFAULT 3889883,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  needs_reconnect BOOLEAN NOT NULL DEFAULT FALSE,
  last_sync_millis BIGINT NOT NULL DEFAULT 0,
  history_id TEXT,
  watch_expiration BIGINT NOT NULL DEFAULT 0,
  send_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE(user_id, email)
);

CREATE TABLE IF NOT EXISTS reminders (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL DEFAULT 'EMAIL',
  source_id TEXT NOT NULL DEFAULT '',
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  task_category TEXT NOT NULL DEFAULT 'IMPORTANT_WORK',
  sender TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  source_sentence TEXT NOT NULL DEFAULT '',
  deadline_millis BIGINT NOT NULL,
  previous_deadline_millis BIGINT NOT NULL DEFAULT 0,
  deadline_changed_at BIGINT NOT NULL DEFAULT 0,
  has_time BOOLEAN NOT NULL DEFAULT TRUE,
  custom_remind_at_millis BIGINT NOT NULL DEFAULT 0,
  morning_reminder_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  followup_check_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  priority TEXT NOT NULL DEFAULT 'MEDIUM',
  score INTEGER NOT NULL DEFAULT 50,
  confidence INTEGER NOT NULL DEFAULT 80,
  needs_review BOOLEAN NOT NULL DEFAULT FALSE,
  review_reason TEXT NOT NULL DEFAULT '',
  review_outcome TEXT NOT NULL DEFAULT '',
  reviewed_at BIGINT NOT NULL DEFAULT 0,
  is_cancelled BOOLEAN NOT NULL DEFAULT FALSE,
  checklist_json TEXT NOT NULL DEFAULT '[]',
  is_edited BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  completed_at_millis BIGINT NOT NULL DEFAULT 0,
  notified_main_at BIGINT NOT NULL DEFAULT 0,
  notified_followup_at BIGINT NOT NULL DEFAULT 0,
  is_unsure BOOLEAN NOT NULL DEFAULT FALSE,
  source_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  created_at BIGINT NOT NULL,
  UNIQUE(user_id, source_type, source_id, external_id)
);

CREATE INDEX IF NOT EXISTS idx_reminders_user_status ON reminders(user_id, status);
CREATE INDEX IF NOT EXISTS idx_reminders_user_deadline ON reminders(user_id, deadline_millis);
CREATE INDEX IF NOT EXISTS idx_reminders_user_status_deadline ON reminders(user_id, status, deadline_millis);
CREATE INDEX IF NOT EXISTS idx_reminders_user_review ON reminders(user_id, needs_review);

CREATE TABLE IF NOT EXISTS notifications (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reminder_id BIGINT REFERENCES reminders(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'DUE',
  title TEXT NOT NULL,
  sender TEXT NOT NULL DEFAULT '',
  source_type TEXT NOT NULL DEFAULT 'EMAIL',
  priority TEXT NOT NULL DEFAULT 'MEDIUM',
  message TEXT NOT NULL,
  deadline_millis BIGINT NOT NULL DEFAULT 0,
  fired_at_millis BIGINT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_fired ON notifications(user_id, fired_at_millis DESC);

CREATE TABLE IF NOT EXISTS sender_rules (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender_key TEXT NOT NULL,
  rule TEXT NOT NULL,
  reject_count INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  UNIQUE(user_id, sender_key)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  device_label TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS notification_log (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reminder_id BIGINT NOT NULL REFERENCES reminders(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  scheduled_for BIGINT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'push',
  sent_at BIGINT NOT NULL,
  UNIQUE(reminder_id, event_type, scheduled_for)
);

CREATE INDEX IF NOT EXISTS idx_notif_log_user ON notification_log(user_id, sent_at DESC);

CREATE TABLE IF NOT EXISTS notification_prefs (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  morning_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  one_day_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  two_hours_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  at_deadline_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  followup_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  new_mail_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  quiet_start_hour INTEGER NOT NULL DEFAULT 22,
  quiet_end_hour INTEGER NOT NULL DEFAULT 6,
  hide_lock_details BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS device_tokens (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL DEFAULT 'android',
  device_label TEXT NOT NULL DEFAULT '',
  updated_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_device_tokens_user ON device_tokens(user_id);

CREATE TABLE IF NOT EXISTS sync_runs (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_email TEXT NOT NULL DEFAULT '',
  scanned INTEGER NOT NULL DEFAULT 0,
  filtered INTEGER NOT NULL DEFAULT 0,
  needs_review INTEGER NOT NULL DEFAULT 0,
  tasks_created INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_code TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_user_created ON sync_runs(user_id, created_at DESC);
