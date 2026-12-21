import { neon, type NeonQueryFunction } from "@neondatabase/serverless";

let cachedSql: NeonQueryFunction<false, false> | null = null;
let senderRulesEnsured: Promise<void> | null = null;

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

// Zero-friction table bootstrap for sender_rules (Mute / Always Important) so existing Neon DBs work without manual SQL.
export async function ensureSenderRulesTable(): Promise<void> {
  if (!senderRulesEnsured) {
    senderRulesEnsured = (async () => {
      const sql = getSql();
      await sql`
        CREATE TABLE IF NOT EXISTS sender_rules (
          id BIGSERIAL PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          sender_key TEXT NOT NULL,
          rule TEXT NOT NULL,
          created_at BIGINT NOT NULL,
          UNIQUE(user_id, sender_key)
        )
      `;
    })().catch((err) => {
      senderRulesEnsured = null;
      throw err;
    });
  }
  return senderRulesEnsured;
}
