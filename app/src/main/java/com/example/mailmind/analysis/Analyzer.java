package com.example.mailmind.analysis;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.example.mailmind.data.db.ReminderItem;
import com.example.mailmind.data.gmail.MessageParser;
import com.example.mailmind.source.RawMessage;

import java.util.List;
import java.util.Locale;

public class Analyzer {

    private static final int MAX_TITLE_LENGTH = 80;
    private final DateExtractor dateExtractor;

    public Analyzer() {
        this(new DateExtractor());
    }

    public Analyzer(@NonNull DateExtractor dateExtractor) {
        this.dateExtractor = dateExtractor;
    }

    @Nullable
    public ReminderItem analyzeEmail(@NonNull RawMessage message, long nowMillis, int accountWeight) {
        int keywordScore = KeywordRules.score(message.getSubject(), message.getBody());
        DateExtractor.ExtractedDate extracted = dateExtractor.extract(
                message.getSubject(),
                message.getBody(),
                message.getReceivedAtMillis()
        );
        if (extracted == null) {
            return null;
        }
        // Require either a keyword match or an explicit Gmail IMPORTANT/STARRED label for emails.
        List<String> labels = message.getLabels();
        boolean importantOrStarred = MessageParser.hasLabel(labels, "IMPORTANT")
                || MessageParser.hasLabel(labels, "STARRED");
        if (keywordScore == KeywordRules.SCORE_NONE && !importantOrStarred) {
            return null;
        }

        int senderScore = computeEmailSenderScore(message.getSender(), importantOrStarred);
        PriorityScorer.ScoreResult scored = PriorityScorer.score(
                extracted.deadlineMillis,
                nowMillis,
                senderScore,
                keywordScore,
                accountWeight
        );

        ReminderItem item = new ReminderItem();
        item.sourceType = message.getSourceType();
        item.sourceId = message.getSourceId();
        item.externalId = message.getExternalId();
        item.title = deriveTitle(message.getSubject(), extracted.sourceSentence);
        item.taskCategory = TaskTypeClassifier.classify(message.getSubject(), message.getBody());
        item.sender = MessageParser.extractSenderDisplay(message.getSender());
        item.subject = message.getSubject();
        item.sourceSentence = extracted.sourceSentence;
        item.deadlineMillis = extracted.deadlineMillis;
        item.customRemindAtMillis = 0L;
        item.morningReminderEnabled = true;
        item.followupCheckEnabled = true;
        item.priority = scored.priority;
        item.score = scored.score;
        item.status = ReminderItem.Status.ACTIVE;
        item.isUnsure = extracted.isUnsure;
        item.sourceDeleted = MessageParser.hasLabel(labels, "TRASH");
        item.createdAt = nowMillis;
        return item;
    }

    private static int computeEmailSenderScore(@NonNull String rawSender, boolean importantOrStarred) {
        if (importantOrStarred) {
            return 25;
        }
        String lower = rawSender.toLowerCase(Locale.ROOT);
        if (lower.contains(".edu") || lower.contains(".ac.") || lower.contains("bank")
                || lower.contains("accounts") || lower.contains("placement") || lower.contains("exam")) {
            return 25;
        }
        if (lower.contains("no-reply") || lower.contains("noreply")) {
            return 10;
        }
        return 10;
    }

    @NonNull
    private static String deriveTitle(@NonNull String subject, @NonNull String sourceSentence) {
        String cleaned = subject.trim().replaceAll("^(?i)(re|fwd):\\s*", "").trim();
        if (cleaned.isEmpty()) {
            cleaned = sourceSentence.trim();
        }
        if (cleaned.isEmpty()) {
            return "Upcoming reminder";
        }
        if (cleaned.length() <= MAX_TITLE_LENGTH) {
            return cleaned;
        }
        return cleaned.substring(0, MAX_TITLE_LENGTH - 1).trim() + "…";
    }
}
