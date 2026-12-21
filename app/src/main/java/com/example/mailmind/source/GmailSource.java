package com.example.mailmind.source;

import androidx.annotation.NonNull;

import com.example.mailmind.data.gmail.GmailClient;
import com.example.mailmind.data.gmail.GmailModels;
import com.example.mailmind.data.gmail.MessageParser;
import com.example.mailmind.util.Constants;

import java.util.ArrayList;
import java.util.List;

public class GmailSource implements Source {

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
        String accessToken = tokenProvider.getAccessToken();
        String query = buildQuery(sinceMillis);
        List<GmailModels.MessageRef> refs = gmailClient.listMessageIds(accessToken, query, maxResults);
        List<RawMessage> messages = new ArrayList<>(refs.size());

        for (GmailModels.MessageRef ref : refs) {
            if (ref == null || ref.id == null || ref.id.isEmpty()) {
                continue;
            }
            if (fetchFullBody) {
                GmailModels.MessageResponse full = gmailClient.getMessageFull(accessToken, ref.id);
                messages.add(MessageParser.parseFullToRawMessage(full, sourceId));
            } else {
                GmailModels.MessageResponse metadata = gmailClient.getMessageMetadata(accessToken, ref.id);
                messages.add(MessageParser.parseMetadataToRawMessage(metadata, sourceId));
            }
        }
        return messages;
    }

    @NonNull
    private String buildQuery(long sinceMillis) {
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
