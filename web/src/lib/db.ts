import { neon, type NeonQueryFunction } from "@neondatabase/serverless";

let cachedSql: NeonQueryFunction<false, false> | null = null;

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
