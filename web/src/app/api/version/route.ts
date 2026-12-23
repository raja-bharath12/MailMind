import {
  isTrustedApkDownloadUrl,
  parseGitHubRelease,
  type GitHubReleasePayload,
  type ParsedAndroidRelease
} from "@/lib/releases";
import { jsonNoStore } from "@/lib/security";

export const runtime = "nodejs";

const DEFAULT_RELEASES_REPO = "raja-bharath12/MailMind";
const CACHE_TTL_MS = 5 * 60_000;

let cachedRelease: { fetchedAt: number; data: ParsedAndroidRelease | null } | null = null;

async function fetchLatestGitHubRelease(): Promise<ParsedAndroidRelease | null> {
  const now = Date.now();
  if (cachedRelease && now - cachedRelease.fetchedAt < CACHE_TTL_MS) {
    return cachedRelease.data;
  }

  const repo = (process.env.GITHUB_RELEASES_REPO || DEFAULT_RELEASES_REPO).trim();
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo)) {
    return null;
  }

  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "MailMind-UpdateChecker"
      },
      signal: AbortSignal.timeout(5_000),
      next: { revalidate: 300 }
    });
    if (!res.ok) {
      cachedRelease = { fetchedAt: now, data: null };
      return null;
    }
    const json = (await res.json()) as GitHubReleasePayload;
    const parsed = parseGitHubRelease(json);
    cachedRelease = { fetchedAt: now, data: parsed };
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Exposes the deployed web build ID (from Vercel's automatic VERCEL_GIT_COMMIT_SHA)
 * and Android APK release metadata.
 *
 * Priority for Android updates:
 *   1. Explicit Vercel env vars (`ANDROID_LATEST_VERSION_CODE` + `ANDROID_APK_URL`)
 *   2. Automatic discovery from GitHub Releases `releases/latest` (cached 5 min)
 *
 * No user data or secrets are returned.
 */
export async function GET() {
  const webVersion = process.env.npm_package_version || "1.0.0";
  const commitSha = (process.env.VERCEL_GIT_COMMIT_SHA || process.env.NEXT_PUBLIC_BUILD_ID || "").trim();
  const buildId = commitSha ? commitSha.slice(0, 12) : webVersion;

  const rawCode = Number(process.env.ANDROID_LATEST_VERSION_CODE ?? "0");
  const envVersionCode = Number.isInteger(rawCode) && rawCode > 0 ? rawCode : 0;
  const envApkUrl = (process.env.ANDROID_APK_URL ?? "").trim();

  let android: ParsedAndroidRelease;
  if (envVersionCode > 0 && isTrustedApkDownloadUrl(envApkUrl)) {
    const envSha = (process.env.ANDROID_APK_SHA256 ?? "").trim().toLowerCase();
    android = {
      latestVersionCode: envVersionCode,
      latestVersionName: (process.env.ANDROID_LATEST_VERSION_NAME ?? `v${envVersionCode}`).trim(),
      downloadUrl: envApkUrl,
      sha256: /^[a-f0-9]{64}$/.test(envSha) ? envSha : "",
      releaseNotes: (process.env.ANDROID_RELEASE_NOTES ?? "").trim().slice(0, 500),
      forceUpdate: process.env.ANDROID_FORCE_UPDATE === "true",
      releasePageUrl: ""
    };
  } else {
    const ghRelease = await fetchLatestGitHubRelease();
    android = ghRelease ?? {
      latestVersionCode: 0,
      latestVersionName: "",
      downloadUrl: "",
      sha256: "",
      releaseNotes: "",
      forceUpdate: false,
      releasePageUrl: ""
    };
  }

  return jsonNoStore({
    version: webVersion,
    buildId,
    webHighlights: [
      "Faster incremental Gmail sync + background cron support",
      "Today 2-column redesign, Calendar, Insights & Connections",
      "One-tap Install app & automatic update alerts"
    ],
    android
  });
}
