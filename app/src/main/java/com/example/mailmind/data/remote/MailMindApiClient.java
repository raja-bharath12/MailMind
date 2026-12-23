package com.example.mailmind.data.remote;

import android.util.Log;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.example.mailmind.BuildConfig;

import org.json.JSONObject;

import java.io.IOException;
import java.util.Collections;
import java.util.concurrent.TimeUnit;

import okhttp3.ConnectionSpec;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.TlsVersion;

/**
 * Lightweight HTTPS client connecting Android to the MailMind Next.js REST API
 * using `Authorization: Bearer <Google ID token>` (verified server-side via Google JWKS).
 * Handles FCM device token registration/removal and reminder action sync.
 */
public class MailMindApiClient {

    private static final String TAG = "MailMindApiClient";
    private static final MediaType JSON = MediaType.get("application/json; charset=utf-8");

    private final OkHttpClient client;
    private final String baseUrl;

    public MailMindApiClient() {
        this(BuildConfig.API_BASE_URL);
    }

    public MailMindApiClient(@Nullable String baseUrl) {
        String trimmed = baseUrl == null ? "" : baseUrl.trim().replaceAll("/+$", "");
        this.baseUrl = trimmed.startsWith("https://") ? trimmed : "";
        ConnectionSpec modernTls = new ConnectionSpec.Builder(ConnectionSpec.MODERN_TLS)
                .tlsVersions(TlsVersion.TLS_1_3, TlsVersion.TLS_1_2)
                .build();
        this.client = new OkHttpClient.Builder()
                .connectionSpecs(Collections.singletonList(modernTls))
                .followRedirects(false)
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(20, TimeUnit.SECONDS)
                .writeTimeout(15, TimeUnit.SECONDS)
                .build();
    }

    public boolean isConfigured() {
        return !baseUrl.isEmpty();
    }

    public boolean registerDeviceToken(
            @NonNull String googleIdToken,
            @NonNull String fcmToken,
            @NonNull String deviceLabel
    ) {
        if (!isConfigured() || googleIdToken.isEmpty() || fcmToken.isEmpty()) {
            return false;
        }
        try {
            JSONObject body = new JSONObject();
            body.put("token", fcmToken);
            body.put("platform", "android");
            body.put("deviceLabel", deviceLabel);

            Request request = new Request.Builder()
                    .url(baseUrl + "/api/devices/token")
                    .header("Authorization", "Bearer " + googleIdToken)
                    .post(RequestBody.create(body.toString(), JSON))
                    .build();
            try (Response response = client.newCall(request).execute()) {
                return response.isSuccessful();
            }
        } catch (Exception e) {
            Log.w(TAG, "Device token registration failed: " + e.getClass().getSimpleName());
            return false;
        }
    }

    public boolean unregisterDeviceToken(
            @NonNull String googleIdToken,
            @Nullable String fcmToken
    ) {
        if (!isConfigured() || googleIdToken.isEmpty()) {
            return false;
        }
        try {
            JSONObject body = new JSONObject();
            if (fcmToken != null && !fcmToken.isEmpty()) {
                body.put("token", fcmToken);
            }
            Request request = new Request.Builder()
                    .url(baseUrl + "/api/devices/token")
                    .header("Authorization", "Bearer " + googleIdToken)
                    .delete(RequestBody.create(body.toString(), JSON))
                    .build();
            try (Response response = client.newCall(request).execute()) {
                return response.isSuccessful();
            }
        } catch (Exception e) {
            Log.w(TAG, "Device token removal failed: " + e.getClass().getSimpleName());
            return false;
        }
    }

    @Nullable
    public String fetchRemindersJson(@NonNull String googleIdToken, @NonNull String timeZoneId) {
        if (!isConfigured() || googleIdToken.isEmpty()) {
            return null;
        }
        String url = baseUrl + "/api/reminders?timezone=" + android.net.Uri.encode(timeZoneId);
        Request request = new Request.Builder()
                .url(url)
                .header("Authorization", "Bearer " + googleIdToken)
                .get()
                .build();
        try (Response response = client.newCall(request).execute()) {
            if (response.isSuccessful() && response.body() != null) {
                return response.body().string();
            }
        } catch (IOException e) {
            Log.w(TAG, "Remote reminders fetch failed: " + e.getClass().getSimpleName());
        }
        return null;
    }

    public boolean patchReminderAction(
            @NonNull String googleIdToken,
            long reminderId,
            @NonNull String action
    ) {
        if (!isConfigured() || googleIdToken.isEmpty() || reminderId <= 0L) {
            return false;
        }
        try {
            JSONObject body = new JSONObject();
            body.put("action", action);
            Request request = new Request.Builder()
                    .url(baseUrl + "/api/reminders/" + reminderId)
                    .header("Authorization", "Bearer " + googleIdToken)
                    .patch(RequestBody.create(body.toString(), JSON))
                    .build();
            try (Response response = client.newCall(request).execute()) {
                return response.isSuccessful();
            }
        } catch (Exception e) {
            Log.w(TAG, "Remote reminder action failed: " + e.getClass().getSimpleName());
            return false;
        }
    }

    public boolean createRemoteReminder(
            @NonNull String googleIdToken,
            @NonNull String sourceType,
            @NonNull String sourceId,
            @NonNull String externalId,
            @NonNull String title,
            @NonNull String taskCategory,
            @NonNull String sender,
            @NonNull String sourceSentence,
            long deadlineMillis,
            boolean hasTime,
            @NonNull String priority
    ) {
        if (!isConfigured() || googleIdToken.isEmpty() || title.trim().isEmpty()) {
            return false;
        }
        try {
            JSONObject body = new JSONObject();
            body.put("sourceType", sourceType);
            body.put("sourceId", sourceId);
            body.put("externalId", externalId);
            body.put("title", title.trim());
            body.put("taskCategory", taskCategory);
            body.put("sender", sender.trim());
            body.put("sourceSentence", sourceSentence.trim());
            body.put("deadlineMillis", deadlineMillis);
            body.put("hasTime", hasTime);
            body.put("priority", priority);
            body.put("morningReminderEnabled", true);
            body.put("followupCheckEnabled", true);

            Request request = new Request.Builder()
                    .url(baseUrl + "/api/reminders")
                    .header("Authorization", "Bearer " + googleIdToken)
                    .post(RequestBody.create(body.toString(), JSON))
                    .build();
            try (Response response = client.newCall(request).execute()) {
                return response.isSuccessful();
            }
        } catch (Exception e) {
            Log.w(TAG, "Remote reminder create failed: " + e.getClass().getSimpleName());
            return false;
        }
    }
}
