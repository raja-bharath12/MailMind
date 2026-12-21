import { NextRequest } from "next/server";
import {
  getAppOrigin,
  HOST_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME
} from "@/lib/auth";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";

export async function POST(request: NextRequest) {
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }
  const isHttps = getAppOrigin(request).startsWith("https://");
  const response = jsonNoStore({ ok: true });
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax",
    path: "/",
    maxAge: 0
  });
  if (isHttps) {
    response.cookies.set(HOST_SESSION_COOKIE_NAME, "", {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: 0
    });
  }
  return response;
}
