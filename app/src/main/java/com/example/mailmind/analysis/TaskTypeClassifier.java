package com.example.mailmind.analysis;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import java.util.Locale;

public final class TaskTypeClassifier {

    public static final String CAT_ASSESSMENT = "ASSESSMENT";
    public static final String CAT_INTERVIEW = "INTERVIEW";
    public static final String CAT_PAYMENT = "PAYMENT";
    public static final String CAT_MEETING = "MEETING";
    public static final String CAT_IMPORTANT_WORK = "IMPORTANT_WORK";

    private TaskTypeClassifier() {
    }

    @NonNull
    public static String classify(@Nullable String title, @Nullable String body) {
        String text = ((title == null ? "" : title) + " " + (body == null ? "" : body))
                .toLowerCase(Locale.ROOT);

        if (containsAny(text, "interview", "hr round", "screening", "placement drive", "viva")) {
            return CAT_INTERVIEW;
        }
        if (containsAny(text, "assessment", "quiz", "exam", "test", "assignment", "lab", "hall ticket", "submit")) {
            return CAT_ASSESSMENT;
        }
        if (containsAny(text, "fee", "payment", "invoice", "emi", "bill", "renewal", "tuition", "overdue")) {
            return CAT_PAYMENT;
        }
        if (containsAny(text, "meeting", "appointment", "demo", "session", "webinar", "standup")) {
            return CAT_MEETING;
        }
        return CAT_IMPORTANT_WORK;
    }

    @NonNull
    public static String displayLabel(@Nullable String category) {
        if (CAT_ASSESSMENT.equals(category)) {
            return "Assessment";
        }
        if (CAT_INTERVIEW.equals(category)) {
            return "Interview";
        }
        if (CAT_PAYMENT.equals(category)) {
            return "Payment";
        }
        if (CAT_MEETING.equals(category)) {
            return "Meeting";
        }
        return "Important Work";
    }

    @NonNull
    public static String buildMorningMessage(
            @Nullable String category,
            @NonNull String title,
            @NonNull String dueTimeLabel
    ) {
        return "Good morning! Today's " + displayLabel(category) + ": \"" + title
                + "\" is due " + dueTimeLabel + ".";
    }

    @NonNull
    public static String buildCompletionCheckQuestion(@Nullable String category, @NonNull String title) {
        if (CAT_ASSESSMENT.equals(category)) {
            return "Did you complete the assessment: \"" + title + "\"?";
        }
        if (CAT_INTERVIEW.equals(category)) {
            return "Did you complete your interview: \"" + title + "\"?";
        }
        if (CAT_PAYMENT.equals(category)) {
            return "Did you finish the payment: \"" + title + "\"?";
        }
        if (CAT_MEETING.equals(category)) {
            return "Did you attend the meeting: \"" + title + "\"?";
        }
        return "Have you completed this important task: \"" + title + "\"?";
    }

    private static boolean containsAny(@NonNull String text, String... keywords) {
        for (String keyword : keywords) {
            if (text.contains(keyword)) {
                return true;
            }
        }
        return false;
    }
}
