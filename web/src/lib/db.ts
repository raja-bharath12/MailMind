import { neon, type NeonQueryFunction } from "@neondatabase/serverless";

let cachedSql: NeonQueryFunction<false, false> | null = null;
let schemaUpgraded: Promise<void> | null = null;

function resolveDatabaseUrl(): string {
  return process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim() || "";
}

// Lazy initialization keeps `next build` safe before DATABASE_URL is provisioned.
export function getSql(): NeonQueryFunction<false, false> {
  if (cachedSql) {
    return cachedSql;
  }
  const databaseUrl = resolveDatabaseUrl();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is not configured");
  }
  cachedSql = neon(databaseUrl);
  return cachedSql;
}

export function isDbConfigured(): boolean {
  return Boolean(resolveDatabaseUrl());
}

/**
 * Safe, idempotent additive migrations so existing Neon databases gain
 * timezone, has_time, confidence/needs_review, deadline-change tracking,
 * sender rejection counts, push subscriptions, notification log/prefs,
 * Gmail watch cursors, and Android FCM device tokens automatically.
 */
export async function ensureSchemaUpgrades(): Promise<void> {
  if (!schemaUpgraded) {
    schemaUpgraded = (async () => {
      const sql = getSql();
      await sql`
        CREATE TABLE IF NOT EXISTS sender_rules (
          id BIGSERIAL PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          sender_key TEXT NOT NULL,
          rule TEXT NOT NULL,
          reject_count INTEGER NOT NULL DEFAULT 0,
          created_at BIGINT NOT NULL,
          UNIQUE(user_id, sender_key)
        )
      `;
      await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'UTC'`;
      await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS ai_consent BOOLEAN NOT NULL DEFAULT FALSE`;
      await sql`ALTER TABLE google_accounts ADD COLUMN IF NOT EXISTS history_id TEXT`;
      await sql`ALTER TABLE google_accounts ADD COLUMN IF NOT EXISTS watch_expiration BIGINT NOT NULL DEFAULT 0`;
      await sql`ALTER TABLE google_accounts ADD COLUMN IF NOT EXISTS send_enabled BOOLEAN NOT NULL DEFAULT FALSE`;
      await sql`ALTER TABLE reminders ADD COLUMN IF NOT EXISTS has_time BOOLEAN NOT NULL DEFAULT TRUE`;
      await sql`ALTER TABLE reminders ADD COLUMN IF NOT EXISTS previous_deadline_millis BIGINT NOT NULL DEFAULT 0`;
      await sql`ALTER TABLE reminders ADD COLUMN IF NOT EXISTS deadline_changed_at BIGINT NOT NULL DEFAULT 0`;
      await sql`ALTER TABLE reminders ADD COLUMN IF NOT EXISTS confidence INTEGER NOT NULL DEFAULT 80`;
      await sql`ALTER TABLE reminders ADD COLUMN IF NOT EXISTS needs_review BOOLEAN NOT NULL DEFAULT FALSE`;
      await sql`ALTER TABLE reminders ADD COLUMN IF NOT EXISTS review_reason TEXT NOT NULL DEFAULT ''`;
      await sql`ALTER TABLE reminders ADD COLUMN IF NOT EXISTS review_outcome TEXT NOT NULL DEFAULT ''`;
      await sql`ALTER TABLE reminders ADD COLUMN IF NOT EXISTS reviewed_at BIGINT NOT NULL DEFAULT 0`;
      await sql`ALTER TABLE reminders ADD COLUMN IF NOT EXISTS is_cancelled BOOLEAN NOT NULL DEFAULT FALSE`;
      await sql`ALTER TABLE reminders ADD COLUMN IF NOT EXISTS checklist_json TEXT NOT NULL DEFAULT '[]'`;
      await sql`ALTER TABLE reminders ADD COLUMN IF NOT EXISTS is_edited BOOLEAN NOT NULL DEFAULT FALSE`;
      await sql`ALTER TABLE sender_rules ADD COLUMN IF NOT EXISTS reject_count INTEGER NOT NULL DEFAULT 0`;
      await sql`CREATE INDEX IF NOT EXISTS idx_reminders_user_review ON reminders(user_id, needs_review)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_reminders_user_status_deadline ON reminders(user_id, status, deadline_millis)`;

      await sql`
        CREATE TABLE IF NOT EXISTS push_subscriptions (
          id BIGSERIAL PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          endpoint TEXT NOT NULL UNIQUE,
          p256dh TEXT NOT NULL,
          auth TEXT NOT NULL,
          device_label TEXT NOT NULL DEFAULT '',
          created_at BIGINT NOT NULL
        )
      `;
      await sql`CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id)`;

      await sql`
        CREATE TABLE IF NOT EXISTS notification_log (
          id BIGSERIAL PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          reminder_id BIGINT NOT NULL REFERENCES reminders(id) ON DELETE CASCADE,
          event_type TEXT NOT NULL,
          scheduled_for BIGINT NOT NULL,
          channel TEXT NOT NULL DEFAULT 'push',
          sent_at BIGINT NOT NULL,
          UNIQUE(reminder_id, event_type, scheduled_for)
        )
      `;
      await sql`CREATE INDEX IF NOT EXISTS idx_notif_log_user ON notification_log(user_id, sent_at DESC)`;

      await sql`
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
        )
      `;

      await sql`
        CREATE TABLE IF NOT EXISTS device_tokens (
          id BIGSERIAL PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          token TEXT NOT NULL UNIQUE,
          platform TEXT NOT NULL DEFAULT 'android',
          device_label TEXT NOT NULL DEFAULT '',
          updated_at BIGINT NOT NULL
        )
      `;
      await sql`CREATE INDEX IF NOT EXISTS idx_device_tokens_user ON device_tokens(user_id)`;

      await sql`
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
        )
      `;
      await sql`ALTER TABLE sync_runs ADD COLUMN IF NOT EXISTS duration_ms INTEGER NOT NULL DEFAULT 0`;
      await sql`ALTER TABLE sync_runs ADD COLUMN IF NOT EXISTS error_code TEXT NOT NULL DEFAULT ''`;
      await sql`CREATE INDEX IF NOT EXISTS idx_sync_runs_user_created ON sync_runs(user_id, created_at DESC)`;
    })().catch((err) => {
      schemaUpgraded = null;
      throw err;
    });
  }
  return schemaUpgraded;
}

export async function ensureSenderRulesTable(): Promise<void> {
  return ensureSchemaUpgrades();
}
