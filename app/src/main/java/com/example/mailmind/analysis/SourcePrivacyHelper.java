package com.example.mailmind.analysis;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Pure Java privacy, OTP-blocking, redaction, and duplicate-merging helpers
 * for on-device Android NotificationListenerService and Share-to-MailMind flows.
 */
public final class SourcePrivacyHelper {

    private static final Pattern PURE_OTP_PATTERN = Pattern.compile(
            "\\b(otp|one[-\\s]?time\\s+password|verification\\s+code|login\\s+code|security\\s+code|passcode)\\b",
            Pattern.CASE_INSENSITIVE
    );
    private static final Pattern ACTION_WORDS = Pattern.compile(
            "\\b(submit|register|apply|pay|due|deadline|exam|test|quiz|interview|meeting|assignment|last\\s+date|before|bill|fee)\\b",
            Pattern.CASE_INSENSITIVE
    );
    private static final Pattern OTP_DIGITS = Pattern.compile(
            "(?i)(otp|code|pin|cvv|passcode|password)\\s*(?:is|:|-)?\\s*\\d{4,8}"
    );
    private static final Pattern PHONE_PATTERN = Pattern.compile(
            "(?:\\+\\d{1,3}[\\s-]?)\\d{4,5}[\\s-]?\\d{4,6}|\\b\\d{3}[\\s-]\\d{3}[\\s-]\\d{4}\\b"
    );
    private static final Pattern LONG_ID_PATTERN = Pattern.compile("\\b\\d{9,}\\b");
    private static final Set<String> STOP_WORDS = new HashSet<>(Arrays.asList(
            "the", "and", "for", "your", "from", "with", "this", "that", "have", "will", "due", "reminder", "mail", "sms"
    ));

    private SourcePrivacyHelper() {
    }

    /**
     * Returns true when a notification/message looks like an OTP or sensitive login code
     * without an actionable task deadline.
     */
    public static boolean isOtpOnlyMessage(@Nullable String text) {
        if (text == null || text.trim().isEmpty()) {
            return true;
        }
        return PURE_OTP_PATTERN.matcher(text).find() && !ACTION_WORDS.matcher(text).find();
    }

    /**
     * Strips OTP/PIN codes, formatted phone numbers, and long numeric IDs before storing or syncing.
     */
    @NonNull
    public static String redactSensitive(@Nullable String input) {
        if (input == null) {
            return "";
        }
        String out = OTP_DIGITS.matcher(input).replaceAll("$1 [REDACTED]");
        out = PHONE_PATTERN.matcher(out).replaceAll("[PHONE]");
        out = LONG_ID_PATTERN.matcher(out).replaceAll("[ID]");
        return out.replaceAll("\\s+", " ").trim();
    }

    /**
     * Returns true when two reminders fall on the same local calendar day and share
     * at least 50% of their meaningful title tokens (preventing duplicate SMS + email alerts).
     */
    public static boolean isLikelyDuplicate(
            @NonNull String titleA,
            long deadlineA,
            @NonNull String titleB,
            long deadlineB,
            @NonNull ZoneId zone
    ) {
        LocalDate dayA = Instant.ofEpochMilli(deadlineA).atZone(zone).toLocalDate();
        LocalDate dayB = Instant.ofEpochMilli(deadlineB).atZone(zone).toLocalDate();
        if (!dayA.equals(dayB)) {
            return false;
        }
        Set<String> tokensA = tokenize(titleA);
        Set<String> tokensB = tokenize(titleB);
        if (tokensA.isEmpty() || tokensB.isEmpty()) {
            return false;
        }
        int overlap = 0;
        for (String t : tokensA) {
            if (tokensB.contains(t)) {
                overlap++;
            }
        }
        int minSize = Math.min(tokensA.size(), tokensB.size());
        return overlap > 0 && ((double) overlap / (double) minSize) >= 0.5;
    }

    @NonNull
    private static Set<String> tokenize(@NonNull String text) {
        String[] parts = text.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9\\s]", " ").split("\\s+");
        Set<String> tokens = new HashSet<>();
        for (String p : parts) {
            if (p.length() >= 3 && !STOP_WORDS.contains(p)) {
                tokens.add(p);
            }
        }
        return tokens;
    }
}
