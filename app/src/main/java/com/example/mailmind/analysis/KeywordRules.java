package com.example.mailmind.analysis;

import androidx.annotation.Nullable;

import java.util.Arrays;
import java.util.List;
import java.util.Locale;

public final class KeywordRules {

    public static final int SCORE_STRONG = 25;
    public static final int SCORE_WEAK = 10;
    public static final int SCORE_NONE = 0;

    private static final List<String> STRONG_KEYWORDS = Arrays.asList(
            "urgent",
            "deadline",
            "last date",
            "due date",
            "due by",
            "submit",
            "submission",
            "interview",
            "exam",
            "viva",
            "payment",
            "invoice",
            "emi",
            "renewal",
            "expires",
            "expiring",
            "overdue",
            "hall ticket",
            "fee reminder",
            "bill due"
    );

    private static final List<String> WEAK_KEYWORDS = Arrays.asList(
            "due",
            "meeting",
            "register",
            "registration",
            "appointment",
            "reminder",
            "schedule",
            "confirm",
            "delivery",
            "assignment",
            "notice"
    );

    private KeywordRules() {
    }

    public static int score(@Nullable String subject, @Nullable String body) {
        String combined = ((subject == null ? "" : subject) + " " + (body == null ? "" : body))
                .toLowerCase(Locale.ROOT);
        if (combined.trim().isEmpty()) {
            return SCORE_NONE;
        }
        for (String keyword : STRONG_KEYWORDS) {
            if (combined.contains(keyword)) {
                return SCORE_STRONG;
            }
        }
        for (String keyword : WEAK_KEYWORDS) {
            if (combined.contains(keyword)) {
                return SCORE_WEAK;
            }
        }
        return SCORE_NONE;
    }

    public static boolean hasActionableKeyword(@Nullable String subject, @Nullable String body) {
        return score(subject, body) > SCORE_NONE;
    }
}
