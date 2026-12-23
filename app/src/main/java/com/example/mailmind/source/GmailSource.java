package com.example.mailmind.source;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.example.mailmind.data.gmail.GmailClient;
import com.example.mailmind.data.gmail.GmailModels;
import com.example.mailmind.data.gmail.MessageParser;
import com.example.mailmind.util.Constants;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

public class GmailSource implements Source {

    public static final class FetchResult {
        @NonNull
        public final List<RawMessage> messages;
        @Nullable
        public final String nextHistoryId;
        public final boolean usedHistoryApi;

        public FetchResult(@NonNull List<RawMessage> messages, @Nullable String nextHistoryId, boolean usedHistoryApi) {
            this.messages = messages;
            this.nextHistoryId = nextHistoryId;
            this.usedHistoryApi = usedHistoryApi;
        }
    }

    @FunctionalInterface
    public interface AccessTokenProvider {
        @NonNull
        String getAccessToken();
    }

    private final GmailClient gmailClient;
    private final String sourceId;
    private final AccessTokenProvider tokenProvider;
    private final String baseQuery;
    private final int maxResults;
    private final boolean fetchFullBody;

    public GmailSource(
            @NonNull GmailClient gmailClient,
            @NonNull String sourceId,
            @NonNull AccessTokenProvider tokenProvider,
            @NonNull String baseQuery,
            int maxResults
    ) {
        this(gmailClient, sourceId, tokenProvider, baseQuery, maxResults, true);
    }

    public GmailSource(
            @NonNull GmailClient gmailClient,
            @NonNull String sourceId,
            @NonNull AccessTokenProvider tokenProvider,
            @NonNull String baseQuery,
            int maxResults,
            boolean fetchFullBody
    ) {
        this.gmailClient = gmailClient;
        this.sourceId = sourceId;
        this.tokenProvider = tokenProvider;
        this.baseQuery = baseQuery;
        this.maxResults = maxResults;
        this.fetchFullBody = fetchFullBody;
    }

    @Override
    @NonNull
    public String getSourceType() {
        return Constants.SOURCE_TYPE_EMAIL;
    }

    @Override
    @NonNull
    public String getSourceId() {
        return sourceId;
    }

    @Override
    @NonNull
    public List<RawMessage> fetchRecent(long sinceMillis) {
        return fetchIncremental(sinceMillis, null).messages;
    }

    /**
     * Fast-path incremental sync via Gmail History API when a saved historyId exists.
     * Falls back to metadata-first query scan when historyId is missing or expired (HTTP 404).
     * Never downloads full message bodies for obvious promotions/newsletters without career/exam words.
     */
    @NonNull
    public FetchResult fetchIncremental(long sinceMillis, @Nullable String savedHistoryId) {
        String accessToken = tokenProvider.getAccessToken();

        if (savedHistoryId != null && !savedHistoryId.trim().isEmpty()) {
            GmailClient.HistorySyncResult hist = gmailClient.listHistoryAddedIds(accessToken, savedHistoryId.trim());
            if (!hist.expired) {
                List<RawMessage> addedMessages = fetchSmartMessages(accessToken, hist.addedMessageIds);
                return new FetchResult(addedMessages, hist.latestHistoryId, true);
            }
        }

        // Capture current profile historyId before scanning so no concurrent mail is missed.
        String freshHistoryId = gmailClient.getProfileHistoryId(accessToken);
        String query = buildQuery(sinceMillis);
        List<GmailModels.MessageRef> refs = gmailClient.listMessageIds(accessToken, query, maxResults);
        List<String> ids = new ArrayList<>(refs.size());
        for (GmailModels.MessageRef ref : refs) {
            if (ref != null && ref.id != null && !ref.id.isEmpty()) {
                ids.add(ref.id);
            }
        }
        List<RawMessage> messages = fetchSmartMessages(accessToken, ids);
        return new FetchResult(messages, freshHistoryId, false);
    }

    @NonNull
    private List<RawMessage> fetchSmartMessages(@NonNull String accessToken, @NonNull List<String> ids) {
        List<RawMessage> messages = new ArrayList<>(ids.size());
        for (String id : ids) {
            if (!fetchFullBody) {
                GmailModels.MessageResponse meta = gmailClient.getMessageMetadata(accessToken, id);
                messages.add(MessageParser.parseMetadataToRawMessage(meta, sourceId));
                continue;
            }
            // Metadata-first check: skip downloading full body for obvious bulk promos/social digests.
            GmailModels.MessageResponse meta = gmailClient.getMessageMetadata(accessToken, id);
            if (shouldSkipFullBodyDownload(meta)) {
                continue;
            }
            GmailModels.MessageResponse full = gmailClient.getMessageFull(accessToken, id);
            messages.add(MessageParser.parseFullToRawMessage(full, sourceId));
        }
        return messages;
    }

    private static boolean shouldSkipFullBodyDownload(@NonNull GmailModels.MessageResponse meta) {
        boolean promoOrSocial = MessageParser.hasLabel(meta.labelIds, "CATEGORY_PROMOTIONS")
                || MessageParser.hasLabel(meta.labelIds, "CATEGORY_SOCIAL");
        boolean isBulk = false;
        String subject = "";
        if (meta.payload != null && meta.payload.headers != null) {
            for (GmailModels.Header h : meta.payload.headers) {
                if (h == null || h.name == null || h.value == null) continue;
                if ("List-Unsubscribe".equalsIgnoreCase(h.name)) isBulk = true;
                else if ("Auto-Submitted".equalsIgnoreCase(h.name) && !"no".equalsIgnoreCase(h.value.trim())) isBulk = true;
                else if ("Subject".equalsIgnoreCase(h.name)) subject = h.value;
            }
        }
        if (!promoOrSocial && !isBulk) {
            return false;
        }
        // Keep bulk mails that look like personal receipts, bookings, exams, interviews, or applications.
        String lower = subject.toLowerCase(Locale.ROOT);
        return !(lower.contains("receipt") || lower.contains("invoice") || lower.contains("bill")
                || lower.contains("ticket") || lower.contains("pnr") || lower.contains("booking")
                || lower.contains("exam") || lower.contains("assessment") || lower.contains("interview")
                || lower.contains("assignment") || lower.contains("deadline") || lower.contains("application")
                || lower.contains("security") || lower.contains("alert") || lower.contains("payment"));
    }

    @NonNull
    public String buildQuery(long sinceMillis) {
        if (sinceMillis <= 0L) {
            return baseQuery;
        }
        long afterEpochSeconds = sinceMillis / 1000L;
        if (baseQuery.trim().isEmpty()) {
            return "after:" + afterEpochSeconds;
        }
        return baseQuery + " after:" + afterEpochSeconds;
    }
}
