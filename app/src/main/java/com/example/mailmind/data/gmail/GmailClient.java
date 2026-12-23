package com.example.mailmind.data.gmail;

import android.util.Log;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.example.mailmind.source.SourceFetchException;
import com.example.mailmind.source.SourceFetchException.ErrorKind;
import com.example.mailmind.util.Constants;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeUnit;

import okhttp3.ConnectionSpec;
import okhttp3.OkHttpClient;
import okhttp3.TlsVersion;
import retrofit2.Call;
import retrofit2.Response;
import retrofit2.Retrofit;
import retrofit2.converter.gson.GsonConverterFactory;

public class GmailClient {

    private static final String TAG = "GmailClient";
    private static final String FORMAT_METADATA = "metadata";
    private static final String FORMAT_FULL = "full";
    private static final List<String> METADATA_HEADERS = Arrays.asList("From", "Subject", "Date", "List-Unsubscribe", "Auto-Submitted");

    public static final class HistorySyncResult {
        @NonNull
        public final List<String> addedMessageIds;
        @Nullable
        public final String latestHistoryId;
        public final boolean expired;

        public HistorySyncResult(@NonNull List<String> addedMessageIds, @Nullable String latestHistoryId, boolean expired) {
            this.addedMessageIds = addedMessageIds;
            this.latestHistoryId = latestHistoryId;
            this.expired = expired;
        }
    }

    private final GmailApiService apiService;

    public GmailClient() {
        if (!Constants.GMAIL_BASE_URL.startsWith("https://")) {
            throw new IllegalStateException("Gmail API endpoint must use HTTPS");
        }
        // Enforce TLS 1.2 / 1.3 only and disable automatic cross-origin redirects; never log tokens or email text.
        ConnectionSpec modernTls = new ConnectionSpec.Builder(ConnectionSpec.MODERN_TLS)
                .tlsVersions(TlsVersion.TLS_1_3, TlsVersion.TLS_1_2)
                .build();
        OkHttpClient okHttpClient = new OkHttpClient.Builder()
                .connectionSpecs(Collections.singletonList(modernTls))
                .followRedirects(false)
                .followSslRedirects(false)
                .connectTimeout(Constants.HTTP_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .readTimeout(Constants.HTTP_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .writeTimeout(Constants.HTTP_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .build();

        Retrofit retrofit = new Retrofit.Builder()
                .baseUrl(Constants.GMAIL_BASE_URL)
                .client(okHttpClient)
                .addConverterFactory(GsonConverterFactory.create())
                .build();

        this.apiService = retrofit.create(GmailApiService.class);
    }

    @NonNull
    public List<GmailModels.MessageRef> listMessageIds(
            @NonNull String accessToken,
            @Nullable String query,
            int maxResults
    ) {
        String bearer = "Bearer " + accessToken;
        int limit = Math.max(1, maxResults);
        List<GmailModels.MessageRef> collected = new ArrayList<>();
        String pageToken = null;

        while (collected.size() < limit) {
            int remaining = limit - collected.size();
            int pageSize = Math.min(Constants.GMAIL_PAGE_SIZE, remaining);
            final String token = pageToken;
            GmailModels.MessageListResponse body = executeWithBackoff(
                    () -> apiService.listMessages(bearer, query, pageSize, token)
            );
            if (body == null || body.messages == null || body.messages.isEmpty()) {
                break;
            }
            collected.addAll(body.messages);
            if (body.nextPageToken == null || body.nextPageToken.trim().isEmpty()) {
                break;
            }
            pageToken = body.nextPageToken.trim();
        }
        return collected;
    }

    @NonNull
    public GmailModels.MessageResponse getMessageMetadata(
            @NonNull String accessToken,
            @NonNull String messageId
    ) {
        String bearer = "Bearer " + accessToken;
        GmailModels.MessageResponse body = executeWithBackoff(
                () -> apiService.getMessageMetadata(bearer, messageId, FORMAT_METADATA, METADATA_HEADERS)
        );
        if (body == null) {
            throw new SourceFetchException(ErrorKind.SERVER, 200, "Empty Gmail message response");
        }
        return body;
    }

    @NonNull
    public GmailModels.MessageResponse getMessageFull(
            @NonNull String accessToken,
            @NonNull String messageId
    ) {
        String bearer = "Bearer " + accessToken;
        GmailModels.MessageResponse body = executeWithBackoff(
                () -> apiService.getMessageFull(bearer, messageId, FORMAT_FULL)
        );
        if (body == null) {
            throw new SourceFetchException(ErrorKind.SERVER, 200, "Empty Gmail message response");
        }
        return body;
    }

    @Nullable
    public String getProfileHistoryId(@NonNull String accessToken) {
        String bearer = "Bearer " + accessToken;
        GmailModels.ProfileResponse profile = executeWithBackoff(() -> apiService.getProfile(bearer));
        if (profile == null || profile.historyId == null || profile.historyId.trim().isEmpty()) {
            return null;
        }
        return profile.historyId.trim();
    }

    @NonNull
    public HistorySyncResult listHistoryAddedIds(@NonNull String accessToken, @NonNull String startHistoryId) {
        String bearer = "Bearer " + accessToken;
        Set<String> ids = new LinkedHashSet<>();
        String latestHistoryId = startHistoryId;
        String pageToken = null;
        int guard = 0;

        while (guard++ < 10) {
            final String token = pageToken;
            Response<GmailModels.HistoryListResponse> response;
            try {
                response = apiService.listHistory(bearer, startHistoryId, "messageAdded", token).execute();
            } catch (IOException e) {
                throw new SourceFetchException(ErrorKind.NETWORK, 0, "Network error reaching Gmail History API", e);
            }
            if (response.code() == 404) {
                // History ID expired; caller falls back to query/full sync.
                return new HistorySyncResult(Collections.emptyList(), null, true);
            }
            if (!response.isSuccessful()) {
                throw mapHttpError(response.code());
            }
            GmailModels.HistoryListResponse body = response.body();
            if (body == null) {
                break;
            }
            if (body.historyId != null && !body.historyId.trim().isEmpty()) {
                latestHistoryId = body.historyId.trim();
            }
            if (body.history != null) {
                for (GmailModels.HistoryRecord rec : body.history) {
                    if (rec == null || rec.messagesAdded == null) continue;
                    for (GmailModels.HistoryMessageAdded added : rec.messagesAdded) {
                        if (added != null && added.message != null && added.message.id != null && !added.message.id.isEmpty()) {
                            ids.add(added.message.id);
                        }
                    }
                }
            }
            if (body.nextPageToken == null || body.nextPageToken.trim().isEmpty()) {
                break;
            }
            pageToken = body.nextPageToken.trim();
        }
        return new HistorySyncResult(new ArrayList<>(ids), latestHistoryId, false);
    }

    @Nullable
    private <T> T executeWithBackoff(@NonNull CallSupplier<T> callSupplier) {
        long delayMs = Constants.INITIAL_BACKOFF_MS;
        for (int attempt = 0; attempt <= Constants.MAX_HTTP_RETRIES; attempt++) {
            Response<T> response;
            try {
                response = callSupplier.get().execute();
            } catch (IOException e) {
                throw new SourceFetchException(ErrorKind.NETWORK, 0, "Network error reaching Gmail API", e);
            }

            if (response.isSuccessful()) {
                return response.body();
            }

            int code = response.code();
            if (shouldRetry(code) && attempt < Constants.MAX_HTTP_RETRIES) {
                long waitMs = computeRetryDelayMs(response.headers().get("Retry-After"), delayMs);
                Log.w(TAG, "Gmail API HTTP " + code + "; retrying attempt " + (attempt + 1));
                sleepQuietly(waitMs);
                delayMs = Math.min(delayMs * 2L, Constants.MAX_BACKOFF_MS);
                continue;
            }

            Log.w(TAG, "Gmail API failed with HTTP " + code);
            throw mapHttpError(code);
        }
        throw new SourceFetchException(ErrorKind.RATE_LIMITED, 429, "Gmail API retry limit reached");
    }

    private static boolean shouldRetry(int httpCode) {
        return httpCode == 429 || httpCode == 502 || httpCode == 503 || httpCode == 504;
    }

    private static long computeRetryDelayMs(@Nullable String retryAfterHeader, long fallbackMs) {
        if (retryAfterHeader != null) {
            try {
                long seconds = Long.parseLong(retryAfterHeader.trim());
                if (seconds > 0L) {
                    return Math.min(seconds * 1000L, Constants.MAX_BACKOFF_MS);
                }
            } catch (NumberFormatException ignored) {
                // Fall back to exponential backoff when header is an HTTP-date or invalid.
            }
        }
        long jitter = ThreadLocalRandom.current().nextLong(0L, 250L);
        return Math.min(fallbackMs + jitter, Constants.MAX_BACKOFF_MS);
    }

    private static void sleepQuietly(long waitMs) {
        try {
            Thread.sleep(waitMs);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new SourceFetchException(ErrorKind.UNKNOWN, 0, "Interrupted during backoff", e);
        }
    }

    @NonNull
    private static SourceFetchException mapHttpError(int httpCode) {
        if (httpCode == 401) {
            return new SourceFetchException(ErrorKind.UNAUTHORIZED, httpCode, "Gmail authorization expired");
        }
        if (httpCode == 403) {
            return new SourceFetchException(ErrorKind.FORBIDDEN, httpCode, "Gmail read-only access denied or quota exceeded");
        }
        if (httpCode == 429) {
            return new SourceFetchException(ErrorKind.RATE_LIMITED, httpCode, "Gmail API rate limit exceeded");
        }
        if (httpCode >= 500) {
            return new SourceFetchException(ErrorKind.SERVER, httpCode, "Gmail service temporarily unavailable");
        }
        return new SourceFetchException(ErrorKind.UNKNOWN, httpCode, "Gmail API returned HTTP " + httpCode);
    }

    @FunctionalInterface
    private interface CallSupplier<T> {
        Call<T> get();
    }
}
