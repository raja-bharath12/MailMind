-- Run this schema once in your Neon Postgres SQL Editor (or via psql "$DATABASE_URL" -f schema.sql).

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL DEFAULT '',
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
  custom_remind_at_millis BIGINT NOT NULL DEFAULT 0,
  morning_reminder_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  followup_check_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  priority TEXT NOT NULL DEFAULT 'MEDIUM',
  score INTEGER NOT NULL DEFAULT 50,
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
  created_at BIGINT NOT NULL,
  UNIQUE(user_id, sender_key)
);
