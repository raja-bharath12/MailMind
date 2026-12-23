export interface GitHubReleaseAsset {
  name?: string;
  browser_download_url?: string;
  size?: number;
}

export interface GitHubReleasePayload {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubReleaseAsset[];
}

export interface ParsedAndroidRelease {
  latestVersionCode: number;
  latestVersionName: string;
  downloadUrl: string;
  sha256: string;
  releaseNotes: string;
  forceUpdate: boolean;
  releasePageUrl: string;
}

/**
 * Parses a GitHub Releases API payload (`releases/latest`) into MailMind's
 * `/api/version` Android update schema.
 *
 * Metadata markers optionally placed in the release body (written automatically
 * by `.github/workflows/android-release.yml`):
 *   VERSION_CODE: 5
 *   SHA256: <64-char-hex>
 *   FORCE_UPDATE: true
 */
export function isTrustedApkDownloadUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "https:" || u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    return (
      host === "github.com" ||
      host === "objects.githubusercontent.com" ||
      host === "release-assets.githubusercontent.com"
    );
  } catch {
    return false;
  }
}

export function parseGitHubRelease(payload: GitHubReleasePayload | null | undefined): ParsedAndroidRelease | null {
  if (!payload || payload.draft || payload.prerelease) {
    return null;
  }

  const assets = Array.isArray(payload.assets) ? payload.assets : [];
  const apkAsset = assets.find(
    (a) =>
      typeof a.name === "string" &&
      a.name.toLowerCase().endsWith(".apk") &&
      isTrustedApkDownloadUrl(a.browser_download_url)
  );
  if (!apkAsset || !apkAsset.browser_download_url) {
    return null;
  }

  const rawBody = typeof payload.body === "string" ? payload.body : "";
  const codeMatch = rawBody.match(/^\s*VERSION_CODE\s*:\s*(\d+)\s*$/im);
  const shaMatch = rawBody.match(/^\s*SHA256\s*:\s*([a-fA-F0-9]{64})\s*$/im);
  const forceMatch = rawBody.match(/^\s*FORCE_UPDATE\s*:\s*(true|yes|1)\s*$/im);

  const rawTag = (payload.tag_name ?? payload.name ?? "").trim();
  const cleanName = rawTag.replace(/^v/i, "").trim() || rawTag;

  let versionCode = codeMatch ? Number(codeMatch[1]) : 0;
  if (!Number.isInteger(versionCode) || versionCode <= 0) {
    // Fallback strictly for numeric tags like v2.3.0 when VERSION_CODE line is absent.
    const semver = cleanName.match(/^(\d+)\.(\d+)\.(\d+)/);
    if (semver) {
      versionCode = Number(semver[1]) * 10_000 + Number(semver[2]) * 100 + Number(semver[3]);
    }
  }
  if (!Number.isInteger(versionCode) || versionCode <= 0) {
    return null;
  }

  // Strip machine metadata lines so only human-readable release notes appear in the app dialog.
  const cleanedNotes = rawBody
    .split(/\r?\n/)
    .filter((line) => !/^\s*(VERSION_CODE|SHA256|FORCE_UPDATE)\s*:/i.test(line))
    .join("\n")
    .trim()
    .slice(0, 500);

  return {
    latestVersionCode: versionCode,
    latestVersionName: cleanName || `v${versionCode}`,
    downloadUrl: apkAsset.browser_download_url,
    sha256: shaMatch ? shaMatch[1].toLowerCase() : "",
    releaseNotes: cleanedNotes,
    forceUpdate: Boolean(forceMatch),
    releasePageUrl:
      typeof payload.html_url === "string" && payload.html_url.startsWith("https://")
        ? payload.html_url
        : ""
  };
}
