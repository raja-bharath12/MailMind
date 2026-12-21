import { NextResponse } from "next/server";
import { isDbConfigured } from "@/lib/db";

export async function GET() {
  return NextResponse.json({
    ok: true,
    databaseConfigured: isDbConfigured(),
    googleClientConfigured: Boolean(process.env.GOOGLE_CLIENT_ID?.trim()),
    googleSecretConfigured: Boolean(process.env.GOOGLE_CLIENT_SECRET?.trim()),
    sessionConfigured: Boolean(process.env.SESSION_SECRET?.trim()),
    encryptionConfigured: Boolean(process.env.TOKEN_ENCRYPTION_KEY?.trim()),
    appUrlConfigured: Boolean(process.env.NEXT_PUBLIC_APP_URL?.trim())
  });
}
