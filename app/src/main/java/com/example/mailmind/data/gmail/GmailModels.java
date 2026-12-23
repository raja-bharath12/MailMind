package com.example.mailmind.data.gmail;

import com.google.gson.annotations.SerializedName;

import java.util.List;

public final class GmailModels {

    private GmailModels() {
    }

    public static class MessageListResponse {
        @SerializedName("messages")
        public List<MessageRef> messages;

        @SerializedName("nextPageToken")
        public String nextPageToken;

        @SerializedName("resultSizeEstimate")
        public int resultSizeEstimate;
    }

    public static class MessageRef {
        @SerializedName("id")
        public String id;

        @SerializedName("threadId")
        public String threadId;
    }

    public static class MessageResponse {
        @SerializedName("id")
        public String id;

        @SerializedName("threadId")
        public String threadId;

        @SerializedName("labelIds")
        public List<String> labelIds;

        @SerializedName("snippet")
        public String snippet;

        @SerializedName("internalDate")
        public String internalDate;

        @SerializedName("payload")
        public Payload payload;
    }

    public static class Payload {
        @SerializedName("mimeType")
        public String mimeType;

        @SerializedName("headers")
        public List<Header> headers;

        @SerializedName("body")
        public Body body;

        @SerializedName("parts")
        public List<Payload> parts;
    }

    public static class Body {
        @SerializedName("size")
        public int size;

        @SerializedName("data")
        public String data;
    }

    public static class Header {
        @SerializedName("name")
        public String name;

        @SerializedName("value")
        public String value;
    }

    public static class ProfileResponse {
        @SerializedName("historyId")
        public String historyId;
    }

    public static class HistoryListResponse {
        @SerializedName("history")
        public List<HistoryRecord> history;

        @SerializedName("nextPageToken")
        public String nextPageToken;

        @SerializedName("historyId")
        public String historyId;
    }

    public static class HistoryRecord {
        @SerializedName("messagesAdded")
        public List<HistoryMessageAdded> messagesAdded;
    }

    public static class HistoryMessageAdded {
        @SerializedName("message")
        public MessageRef message;
    }
}
