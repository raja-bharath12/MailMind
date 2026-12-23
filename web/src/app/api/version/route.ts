import { jsonNoStore } from "@/lib/security";

export const runtime = "nodejs";

/**
 * Exposes the deployed web build ID (from Vercel's automatic VERCEL_GIT_COMMIT_SHA)
 * and optional Android APK release metadata from environment variables so both
 * Web/PWA and Android clients can notify users and prompt updates safely.
 *
 * No user data or secrets are returned.
 */
export async function GET() {
  const webVersion = process.env.npm_package_version || "1.0.0";
  const commitSha = (process.env.VERCEL_GIT_COMMIT_SHA || process.env.NEXT_PUBLIC_BUILD_ID || "").trim();
  const buildId = commitSha ? commitSha.slice(0, 12) : webVersion;

  const rawCode = Number(process.env.ANDROID_LATEST_VERSION_CODE ?? "0");
  const latestVersionCode = Number.isInteger(rawCode) && rawCode > 0 ? rawCode : 0;
  const latestVersionName = (process.env.ANDROID_LATEST_VERSION_NAME ?? "").trim();
  const rawApkUrl = (process.env.ANDROID_APK_URL ?? "").trim();
  const downloadUrl = rawApkUrl.startsWith("https://") ? rawApkUrl : "";
  const sha256 = (process.env.ANDROID_APK_SHA256 ?? "").trim().toLowerCase();
  const releaseNotes = (process.env.ANDROID_RELEASE_NOTES ?? "").trim().slice(0, 500);
  const forceUpdate = process.env.ANDROID_FORCE_UPDATE === "true";

  return jsonNoStore({
    version: webVersion,
    buildId,
    android: {
      latestVersionCode,
      latestVersionName,
      downloadUrl,
      sha256: /^[a-f0-9]{64}$/.test(sha256) ? sha256 : "",
      releaseNotes,
      forceUpdate
    }
  });
}
