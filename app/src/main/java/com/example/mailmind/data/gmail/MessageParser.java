package com.example.mailmind.data.gmail;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.example.mailmind.source.RawMessage;
import com.example.mailmind.util.Constants;
import com.example.mailmind.util.DateUtils;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.List;
import java.util.regex.Pattern;

public final class MessageParser {

    private static final Pattern SCRIPT_STYLE_PATTERN =
            Pattern.compile("(?is)<(script|style)[^>]*>.*?</\\1>");
    private static final Pattern BLOCK_BREAK_PATTERN =
            Pattern.compile("(?i)</?(br|p|div|li|tr|h[1-6])[^>]*>");
    private static final Pattern HTML_TAG_PATTERN = Pattern.compile("(?s)<[^>]+>");
    private static final Pattern MULTI_SPACE_PATTERN = Pattern.compile("[ \\t]+");
    private static final Pattern MULTI_NEWLINE_PATTERN = Pattern.compile("\\n{3,}");

    private MessageParser() {
    }

    @NonNull
    public static RawMessage parseMetadataToRawMessage(
            @NonNull GmailModels.MessageResponse message,
            @NonNull String sourceId
    ) {
        return parseInternal(message, sourceId, false);
    }

    @NonNull
    public static RawMessage parseFullToRawMessage(
            @NonNull GmailModels.MessageResponse message,
            @NonNull String sourceId
    ) {
        return parseInternal(message, sourceId, true);
    }

    @NonNull
    private static RawMessage parseInternal(
            @NonNull GmailModels.MessageResponse message,
            @NonNull String sourceId,
            boolean includeBody
    ) {
        String sender = "";
        String subject = "";
        String dateHeader = "";

        if (message.payload != null && message.payload.headers != null) {
            for (GmailModels.Header header : message.payload.headers) {
                if (header == null || header.name == null) {
                    continue;
                }
                String value = header.value == null ? "" : header.value.trim();
                if ("From".equalsIgnoreCase(header.name)) {
                    sender = value;
                } else if ("Subject".equalsIgnoreCase(header.name)) {
                    subject = value;
                } else if ("Date".equalsIgnoreCase(header.name)) {
                    dateHeader = value;
                }
            }
        }

        long receivedAtMillis = parseInternalDate(message.internalDate);
        if (receivedAtMillis <= 0L) {
            receivedAtMillis = DateUtils.parseRfc2822Date(dateHeader);
        }

        String body = includeBody ? extractBodyText(message) : "";
        // Prefer threadId so Gmail web deep links (#all/<threadId>) open the exact thread reliably.
        String externalId = (message.threadId != null && !message.threadId.trim().isEmpty())
                ? message.threadId.trim()
                : message.id;
        return new RawMessage(
                externalId,
                sender,
                subject,
                body,
                receivedAtMillis,
                message.labelIds,
                Constants.SOURCE_TYPE_EMAIL,
                sourceId
        );
    }

    @NonNull
    static String extractBodyText(@NonNull GmailModels.MessageResponse message) {
        if (message.payload != null) {
            String plain = findPartData(message.payload, "text/plain");
            if (!plain.isEmpty()) {
                return plain;
            }
            String html = findPartData(message.payload, "text/html");
            if (!html.isEmpty()) {
                return stripHtml(html);
            }
        }
        return message.snippet == null ? "" : message.snippet.trim();
    }

    @NonNull
    private static String findPartData(@NonNull GmailModels.Payload payload, @NonNull String targetMime) {
        String mime = payload.mimeType == null ? "" : payload.mimeType.toLowerCase(java.util.Locale.ROOT);
        if (mime.startsWith(targetMime) && payload.body != null && payload.body.data != null) {
            String decoded = decodeBase64Url(payload.body.data);
            if (!decoded.trim().isEmpty()) {
                return decoded.trim();
            }
        }
        if (payload.parts != null) {
            for (GmailModels.Payload part : payload.parts) {
                if (part == null) {
                    continue;
                }
                String nested = findPartData(part, targetMime);
                if (!nested.isEmpty()) {
                    return nested;
                }
            }
        }
        return "";
    }

    @NonNull
    public static String decodeBase64Url(@Nullable String data) {
        if (data == null || data.trim().isEmpty()) {
            return "";
        }
        String normalized = data.trim().replace('-', '+').replace('_', '/');
        while (normalized.length() % 4 != 0) {
            normalized += "=";
        }
        try {
            // java.util.Base64 works identically on JVM unit tests and Android API 26+.
            byte[] decoded = Base64.getDecoder().decode(normalized);
            return new String(decoded, StandardCharsets.UTF_8);
        } catch (IllegalArgumentException ignored) {
            return "";
        }
    }

    @NonNull
    public static String stripHtml(@Nullable String html) {
        if (html == null || html.trim().isEmpty()) {
            return "";
        }
        String text = SCRIPT_STYLE_PATTERN.matcher(html).replaceAll(" ");
        text = BLOCK_BREAK_PATTERN.matcher(text).replaceAll("\n");
        text = HTML_TAG_PATTERN.matcher(text).replaceAll(" ");
        text = text.replace("&nbsp;", " ")
                .replace("&amp;", "&")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&quot;", "\"")
                .replace("&#39;", "'");
        text = MULTI_SPACE_PATTERN.matcher(text).replaceAll(" ");
        text = MULTI_NEWLINE_PATTERN.matcher(text).replaceAll("\n\n");
        return text.trim();
    }

    @NonNull
    public static String extractSenderDisplay(@Nullable String rawFrom) {
        if (rawFrom == null) {
            return "";
        }
        String trimmed = rawFrom.trim();
        if (trimmed.isEmpty()) {
            return "";
        }
        int ltIndex = trimmed.indexOf('<');
        int gtIndex = trimmed.indexOf('>');
        if (ltIndex > 0) {
            String displayName = trimmed.substring(0, ltIndex).trim();
            if (displayName.length() >= 2
                    && displayName.startsWith("\"")
                    && displayName.endsWith("\"")) {
                displayName = displayName.substring(1, displayName.length() - 1).trim();
            }
            if (!displayName.isEmpty()) {
                return displayName;
            }
        }
        if (ltIndex >= 0 && gtIndex > ltIndex + 1) {
            return trimmed.substring(ltIndex + 1, gtIndex).trim();
        }
        return trimmed;
    }

    @NonNull
    public static String extractSenderEmail(@Nullable String rawFrom) {
        if (rawFrom == null) {
            return "";
        }
        int ltIndex = rawFrom.indexOf('<');
        int gtIndex = rawFrom.indexOf('>');
        if (ltIndex >= 0 && gtIndex > ltIndex + 1) {
            return rawFrom.substring(ltIndex + 1, gtIndex).trim();
        }
        return rawFrom.trim();
    }

    public static boolean hasLabel(@Nullable List<String> labels, @NonNull String targetLabel) {
        if (labels == null) {
            return false;
        }
        for (String label : labels) {
            if (targetLabel.equals(label)) {
                return true;
            }
        }
        return false;
    }

    private static long parseInternalDate(@Nullable String internalDate) {
        if (internalDate == null || internalDate.trim().isEmpty()) {
            return 0L;
        }
        try {
            return Long.parseLong(internalDate.trim());
        } catch (NumberFormatException ignored) {
            return 0L;
        }
    }
}
