package com.example.mailmind.analysis;

import androidx.annotation.NonNull;

public final class PriorityScorer {

    public enum Priority {
        HIGH,
        MEDIUM,
        LOW
    }

    private static final long HOUR_MS = 60L * 60L * 1000L;
    private static final long DAY_MS = 24L * HOUR_MS;

    private PriorityScorer() {
    }

    public static final class ScoreResult {
        public final int score;
        @NonNull
        public final Priority priority;

        ScoreResult(int score, @NonNull Priority priority) {
            this.score = score;
            this.priority = priority;
        }
    }

    @NonNull
    public static ScoreResult score(
            long deadlineMillis,
            long nowMillis,
            int senderScore,
            int keywordScore,
            int accountWeight
    ) {
        int deadlineScore = computeDeadlineScore(deadlineMillis, nowMillis);
        int boundedSender = clamp(senderScore, 0, 25);
        int boundedKeyword = clamp(keywordScore, 0, 25);
        int total = Math.max(0, deadlineScore + boundedSender + boundedKeyword + accountWeight);
        return new ScoreResult(total, levelForScore(total));
    }

    public static int computeDeadlineScore(long deadlineMillis, long nowMillis) {
        long remaining = deadlineMillis - nowMillis;
        if (remaining <= DAY_MS) {
            return 50;
        }
        if (remaining <= 3L * DAY_MS) {
            return 35;
        }
        if (remaining <= 7L * DAY_MS) {
            return 20;
        }
        return 5;
    }

    @NonNull
    public static Priority levelForScore(int score) {
        if (score >= 70) {
            return Priority.HIGH;
        }
        if (score >= 40) {
            return Priority.MEDIUM;
        }
        return Priority.LOW;
    }

    private static int clamp(int value, int min, int max) {
        return Math.max(min, Math.min(max, value));
    }
}
