package com.example.mailmind.update;

import android.app.Activity;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.FileProvider;

import com.example.mailmind.BuildConfig;
import com.example.mailmind.R;
import com.example.mailmind.notify.NotificationHelper;
import com.example.mailmind.ui.home.HomeActivity;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import okhttp3.ConnectionSpec;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.TlsVersion;

/**
 * Checks `/api/version` for a newer Android APK release, posts a deduplicated
 * "Update available" notification, downloads the HTTPS APK to app-private storage
 * (with optional SHA-256 verification), and launches Android's system package installer.
 */
public final class AppUpdateChecker {

    public static final String EXTRA_OPEN_UPDATE = "extra_open_update";
    private static final String CHANNEL_UPDATES_ID = "mailmind_app_updates";
    private static final String PREFS_UPDATES = "mailmind_updates";
    private static final String KEY_LAST_NOTIFIED_VERSION = "last_notified_version_code";
    private static final String KEY_LAST_SEEN_VERSION = "last_seen_version_code";
    private static final int NOTIFICATION_ID_UPDATE = 9901;
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    private static Handler mainHandler() {
        return new Handler(Looper.getMainLooper());
    }

    public static final class UpdateInfo {
        public final int versionCode;
        @NonNull
        public final String versionName;
        @NonNull
        public final String downloadUrl;
        @NonNull
        public final String sha256;
        @NonNull
        public final String releaseNotes;
        public final boolean forceUpdate;

        public UpdateInfo(
                int versionCode,
                @NonNull String versionName,
                @NonNull String downloadUrl,
                @NonNull String sha256,
                @NonNull String releaseNotes,
                boolean forceUpdate
        ) {
            this.versionCode = versionCode;
            this.versionName = versionName;
            this.downloadUrl = downloadUrl;
            this.sha256 = sha256;
            this.releaseNotes = releaseNotes;
            this.forceUpdate = forceUpdate;
        }
    }

    public interface UpdateCallback {
        void onUpdateAvailable(@NonNull UpdateInfo info);
    }

    public interface ManualUpdateCallback {
        void onUpdateAvailable(@NonNull UpdateInfo info);

        void onUpToDate(@NonNull String currentVersionName);

        void onError(@NonNull String message);
    }

    public interface InstallCallback {
        void onStatus(@NonNull String message);

        void onError(@NonNull String message);

        void onNeedsInstallPermission();

        void onReadyToInstall();
    }

    public interface ProgressCallback extends InstallCallback {
        void onProgress(int percent, long downloadedBytes, long totalBytes);

        void onVerifying();
    }

    /**
     * Returns true once immediately after upgrading from an older versionCode.
     * Records the initial version silently on first install so new users aren't interrupted.
     */
    public static boolean checkIfAppWasUpdated(@NonNull Context context) {
        SharedPreferences prefs = context.getApplicationContext()
                .getSharedPreferences(PREFS_UPDATES, Context.MODE_PRIVATE);
        int lastSeen = prefs.getInt(KEY_LAST_SEEN_VERSION, 0);
        if (lastSeen == 0) {
            prefs.edit().putInt(KEY_LAST_SEEN_VERSION, BuildConfig.VERSION_CODE).apply();
            return false;
        }
        return BuildConfig.VERSION_CODE > lastSeen;
    }

    public static void markVersionSeen(@NonNull Context context) {
        context.getApplicationContext()
                .getSharedPreferences(PREFS_UPDATES, Context.MODE_PRIVATE)
                .edit()
                .putInt(KEY_LAST_SEEN_VERSION, BuildConfig.VERSION_CODE)
                .apply();
    }

    @NonNull
    public static String formatBytes(long bytes) {
        if (bytes < 1024L) return bytes + " B";
        if (bytes < 1024L * 1024L) return String.format(Locale.ROOT, "%.1f KB", bytes / 1024.0);
        return String.format(Locale.ROOT, "%.1f MB", bytes / (1024.0 * 1024.0));
    }

    private AppUpdateChecker() {
    }

    private static final long MAX_APK_BYTES = 100L * 1024L * 1024L;
    private static final String[] TRUSTED_APK_HOSTS = new String[]{
            "github.com",
            "objects.githubusercontent.com",
            "release-assets.githubusercontent.com"
    };

    public static boolean isTrustedApkUrl(@Nullable String rawUrl) {
        if (rawUrl == null) {
            return false;
        }
        String trimmed = rawUrl.trim();
        if (!trimmed.startsWith("https://")) {
            return false;
        }
        try {
            java.net.URI uri = new java.net.URI(trimmed);
            if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getUserInfo() != null) {
                return false;
            }
            String host = uri.getHost();
            if (host == null) {
                return false;
            }
            String lower = host.toLowerCase(Locale.ROOT);
            for (String allowed : TRUSTED_APK_HOSTS) {
                if (lower.equals(allowed)) {
                    return true;
                }
            }
            return false;
        } catch (Exception ignored) {
            return false;
        }
    }

    /**
     * Pure JSON parser (unit-testable). Returns UpdateInfo only when
     * latestVersionCode > currentVersionCode and downloadUrl uses HTTPS on a trusted host.
     */
    @Nullable
    public static UpdateInfo parseUpdateInfo(@Nullable String json, int currentVersionCode) {
        if (json == null || json.trim().isEmpty()) {
            return null;
        }
        try {
            JsonObject root = JsonParser.parseString(json).getAsJsonObject();
            if (!root.has("android") || !root.get("android").isJsonObject()) {
                return null;
            }
            JsonObject androidObj = root.getAsJsonObject("android");
            int latestCode = androidObj.has("latestVersionCode") ? androidObj.get("latestVersionCode").getAsInt() : 0;
            String downloadUrl = androidObj.has("downloadUrl") && !androidObj.get("downloadUrl").isJsonNull()
                    ? androidObj.get("downloadUrl").getAsString().trim()
                    : "";
            if (latestCode <= currentVersionCode || !isTrustedApkUrl(downloadUrl)) {
                return null;
            }
            String versionName = androidObj.has("latestVersionName") && !androidObj.get("latestVersionName").isJsonNull()
                    ? androidObj.get("latestVersionName").getAsString().trim()
                    : "v" + latestCode;
            if (versionName.isEmpty()) {
                versionName = "v" + latestCode;
            }
            String sha256 = androidObj.has("sha256") && !androidObj.get("sha256").isJsonNull()
                    ? androidObj.get("sha256").getAsString().trim().toLowerCase(Locale.ROOT)
                    : "";
            if (!sha256.matches("^[a-f0-9]{64}$")) {
                sha256 = "";
            }
            String releaseNotes = androidObj.has("releaseNotes") && !androidObj.get("releaseNotes").isJsonNull()
                    ? androidObj.get("releaseNotes").getAsString().trim()
                    : "";
            boolean forceUpdate = androidObj.has("forceUpdate") && !androidObj.get("forceUpdate").isJsonNull()
                    && androidObj.get("forceUpdate").getAsBoolean();
            return new UpdateInfo(latestCode, versionName, downloadUrl, sha256, releaseNotes, forceUpdate);
        } catch (Exception ignored) {
            return null;
        }
    }

    public static boolean verifySha256(@NonNull File file, @NonNull String expectedHex) {
        if (expectedHex.isEmpty()) {
            return true;
        }
        try (FileInputStream fis = new FileInputStream(file)) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[8192];
            int read;
            while ((read = fis.read(buf)) != -1) {
                md.update(buf, 0, read);
            }
            byte[] digest = md.digest();
            StringBuilder hex = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                hex.append(String.format(Locale.ROOT, "%02x", b));
            }
            return expectedHex.equalsIgnoreCase(hex.toString());
        } catch (Exception ignored) {
            return false;
        }
    }

    @Nullable
    public static UpdateInfo checkForUpdateSync(@NonNull Context context) {
        String baseUrl = BuildConfig.API_BASE_URL == null ? "" : BuildConfig.API_BASE_URL.trim().replaceAll("/+$", "");
        if (!baseUrl.startsWith("https://")) {
            return null;
        }
        try {
            OkHttpClient client = buildClient();
            Request request = new Request.Builder()
                    .url(baseUrl + "/api/version")
                    .get()
                    .build();
            try (Response response = client.newCall(request).execute()) {
                if (!response.isSuccessful() || response.body() == null) {
                    return null;
                }
                UpdateInfo info = parseUpdateInfo(response.body().string(), BuildConfig.VERSION_CODE);
                if (info != null) {
                    showUpdateNotificationOnce(context, info);
                }
                return info;
            }
        } catch (Exception ignored) {
            return null;
        }
    }

    public static void checkForUpdateAsync(@NonNull Context context, @NonNull UpdateCallback callback) {
        Context appContext = context.getApplicationContext();
        EXECUTOR.execute(() -> {
            UpdateInfo info = checkForUpdateSync(appContext);
            if (info != null) {
                mainHandler().post(() -> callback.onUpdateAvailable(info));
            }
        });
    }

    public static void checkForUpdateManual(@NonNull Context context, @NonNull ManualUpdateCallback callback) {
        String baseUrl = BuildConfig.API_BASE_URL == null ? "" : BuildConfig.API_BASE_URL.trim().replaceAll("/+$", "");
        if (!baseUrl.startsWith("https://")) {
            callback.onError("Update server URL is not configured in this build.");
            return;
        }
        Context appContext = context.getApplicationContext();
        EXECUTOR.execute(() -> {
            try {
                OkHttpClient client = buildClient();
                Request request = new Request.Builder()
                        .url(baseUrl + "/api/version")
                        .get()
                        .build();
                try (Response response = client.newCall(request).execute()) {
                    if (!response.isSuccessful() || response.body() == null) {
                        mainHandler().post(() -> callback.onError("Could not reach update server (HTTP " + response.code() + ")."));
                        return;
                    }
                    String body = response.body().string();
                    UpdateInfo info = parseUpdateInfo(body, BuildConfig.VERSION_CODE);
                    if (info != null) {
                        showUpdateNotificationOnce(appContext, info);
                        mainHandler().post(() -> callback.onUpdateAvailable(info));
                    } else {
                        mainHandler().post(() -> callback.onUpToDate(BuildConfig.VERSION_NAME));
                    }
                }
            } catch (Exception ignored) {
                mainHandler().post(() -> callback.onError("Could not check for updates. Check your internet connection."));
            }
        });
    }

    public static void showUpdateNotificationOnce(@NonNull Context context, @NonNull UpdateInfo info) {
        SharedPreferences prefs = context.getApplicationContext()
                .getSharedPreferences(PREFS_UPDATES, Context.MODE_PRIVATE);
        int lastNotified = prefs.getInt(KEY_LAST_NOTIFIED_VERSION, 0);
        if (lastNotified >= info.versionCode) {
            return;
        }
        if (!NotificationHelper.canPostNotifications(context)) {
            return;
        }
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager != null) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_UPDATES_ID,
                    "App updates",
                    NotificationManager.IMPORTANCE_DEFAULT
            );
            channel.setDescription("Alerts when a newer version of MailMind is ready to install");
            manager.createNotificationChannel(channel);
        }

        Intent openIntent = new Intent(context, HomeActivity.class)
                .putExtra(EXTRA_OPEN_UPDATE, true)
                .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(
                context,
                NOTIFICATION_ID_UPDATE,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        String body = info.releaseNotes.isEmpty()
                ? "MailMind " + info.versionName + " is ready. Tap to download & install."
                : info.versionName + " · " + info.releaseNotes;

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_UPDATES_ID)
                .setSmallIcon(R.drawable.ic_bell)
                .setContentTitle("MailMind update available")
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setAutoCancel(true)
                .setContentIntent(pi);

        NotificationManagerCompat.from(context).notify(NOTIFICATION_ID_UPDATE, builder.build());
        prefs.edit().putInt(KEY_LAST_NOTIFIED_VERSION, info.versionCode).apply();
    }

    public static void downloadAndInstall(
            @NonNull Activity activity,
            @NonNull UpdateInfo info,
            @NonNull InstallCallback callback
    ) {
        if (!info.downloadUrl.startsWith("https://")) {
            callback.onError("Update URL must use HTTPS.");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !activity.getPackageManager().canRequestPackageInstalls()) {
            Intent permIntent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + activity.getPackageName())
            );
            activity.startActivity(permIntent);
            callback.onNeedsInstallPermission();
            return;
        }

        mainHandler().post(() -> callback.onStatus("Downloading MailMind " + info.versionName + "…"));
        Context appContext = activity.getApplicationContext();

        EXECUTOR.execute(() -> {
            File dir = appContext.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (dir == null || (!dir.exists() && !dir.mkdirs())) {
                mainHandler().post(() -> callback.onError("Could not access download folder."));
                return;
            }
            File apkFile = new File(dir, "mailmind-update.apk");
            OkHttpClient client = buildClient();
            Request request = new Request.Builder().url(info.downloadUrl).get().build();
            try (Response response = client.newCall(request).execute()) {
                if (!response.isSuccessful() || response.body() == null) {
                    mainHandler().post(() -> callback.onError("Download failed (HTTP " + response.code() + ")."));
                    return;
                }
                // Verify final redirect destination stayed on HTTPS & a trusted host, and reject HTML error pages.
                String finalUrl = response.request().url().toString();
                if (!isTrustedApkUrl(finalUrl)) {
                    mainHandler().post(() -> callback.onError("Update download blocked: untrusted redirect URL."));
                    return;
                }
                String contentType = response.header("Content-Type", "");
                if (contentType != null && contentType.toLowerCase(Locale.ROOT).contains("text/html")) {
                    mainHandler().post(() -> callback.onError("Update download returned a web page instead of an APK."));
                    return;
                }
                long totalBytes = response.body().contentLength();
                if (totalBytes > MAX_APK_BYTES) {
                    mainHandler().post(() -> callback.onError("Update file exceeds safe size limit."));
                    return;
                }
                long downloaded = 0L;
                int lastPercent = -1;
                try (InputStream in = response.body().byteStream();
                     FileOutputStream out = new FileOutputStream(apkFile)) {
                    byte[] buffer = new byte[8192];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        downloaded += read;
                        if (downloaded > MAX_APK_BYTES) {
                            //noinspection ResultOfMethodCallIgnored
                            apkFile.delete();
                            mainHandler().post(() -> callback.onError("Update file exceeded safe size limit."));
                            return;
                        }
                        out.write(buffer, 0, read);
                        if (callback instanceof ProgressCallback && totalBytes > 0L) {
                            int pct = (int) Math.min(100L, (downloaded * 100L) / totalBytes);
                            if (pct != lastPercent) {
                                lastPercent = pct;
                                final long dl = downloaded;
                                mainHandler().post(() -> ((ProgressCallback) callback).onProgress(pct, dl, totalBytes));
                            }
                        }
                    }
                }
            } catch (Exception e) {
                mainHandler().post(() -> callback.onError("Could not download update. Check your internet connection."));
                return;
            }

            if (callback instanceof ProgressCallback) {
                mainHandler().post(() -> ((ProgressCallback) callback).onVerifying());
            }

            if (!info.sha256.isEmpty() && !verifySha256(apkFile, info.sha256)) {
                //noinspection ResultOfMethodCallIgnored
                apkFile.delete();
                mainHandler().post(() -> callback.onError("Downloaded file checksum did not match. Update aborted for safety."));
                return;
            }

            mainHandler().post(() -> {
                callback.onReadyToInstall();
                Uri apkUri = FileProvider.getUriForFile(
                        activity,
                        activity.getPackageName() + ".fileprovider",
                        apkFile
                );
                Intent installIntent = new Intent(Intent.ACTION_VIEW)
                        .setDataAndType(apkUri, "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(installIntent);
            });
        });
    }

    private static OkHttpClient buildClient() {
        ConnectionSpec modernTls = new ConnectionSpec.Builder(ConnectionSpec.MODERN_TLS)
                .tlsVersions(TlsVersion.TLS_1_3, TlsVersion.TLS_1_2)
                .build();
        return new OkHttpClient.Builder()
                .connectionSpecs(Collections.singletonList(modernTls))
                .followSslRedirects(false)
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(60, TimeUnit.SECONDS)
                .build();
    }
}
