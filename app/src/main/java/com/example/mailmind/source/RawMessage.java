package com.example.mailmind.source;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

public final class RawMessage {

    @NonNull
    private final String externalId;
    @NonNull
    private final String sender;
    @NonNull
    private final String subject;
    @NonNull
    private final String body;
    private final long receivedAtMillis;
    @NonNull
    private final List<String> labels;
    @NonNull
    private final String sourceType;
    @NonNull
    private final String sourceId;

    public RawMessage(
            @Nullable String externalId,
            @Nullable String sender,
            @Nullable String subject,
            @Nullable String body,
            long receivedAtMillis,
            @Nullable List<String> labels,
            @Nullable String sourceType,
            @Nullable String sourceId
    ) {
        this.externalId = nonNull(externalId);
        this.sender = nonNull(sender);
        this.subject = nonNull(subject);
        this.body = nonNull(body);
        this.receivedAtMillis = receivedAtMillis;
        this.labels = labels == null
                ? Collections.emptyList()
                : Collections.unmodifiableList(new ArrayList<>(labels));
        this.sourceType = nonNull(sourceType);
        this.sourceId = nonNull(sourceId);
    }

    @NonNull
    public String getExternalId() {
        return externalId;
    }

    @NonNull
    public String getSender() {
        return sender;
    }

    @NonNull
    public String getSubject() {
        return subject;
    }

    @NonNull
    public String getBody() {
        return body;
    }

    public long getReceivedAtMillis() {
        return receivedAtMillis;
    }

    @NonNull
    public List<String> getLabels() {
        return labels;
    }

    @NonNull
    public String getSourceType() {
        return sourceType;
    }

    @NonNull
    public String getSourceId() {
        return sourceId;
    }

    @NonNull
    private static String nonNull(@Nullable String value) {
        return value == null ? "" : value;
    }
}
