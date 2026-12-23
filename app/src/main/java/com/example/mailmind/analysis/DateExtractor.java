package com.example.mailmind.analysis;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.joestelmach.natty.DateGroup;
import com.joestelmach.natty.Parser;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class DateExtractor {

    private static final Pattern SENTENCE_SPLIT = Pattern.compile("(?<=[.!?\\n])\\s+");
    private static final Pattern AMBIGUOUS_NUMERIC_DATE =
            Pattern.compile("\\b(0?[1-9]|1[0-2])/(0?[1-9]|1[0-2])(?:/(\\d{2,4}))?\\b");
    private static final Pattern UNAMBIGUOUS_DMY_DATE =
            Pattern.compile("\\b(1[3-9]|2[0-9]|3[01])/(0?[1-9]|1[0-2])(?:/(\\d{2,4}))?\\b");
    private static final Pattern EXPLICIT_TIME_12H =
            Pattern.compile("\\b(1[0-2]|0?[1-9])(?::([0-5]\\d))?\\s*(am|pm)\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern EXPLICIT_TIME_24H =
            Pattern.compile("\\b([01]?\\d|2[0-3]):([0-5]\\d)\\b");
    private static final Pattern FUTURE_INTENT_PATTERN =
            Pattern.compile("\\b(next\\s+year|upcoming|will\\s+be\\s+held|scheduled|renew|expires?|register|apply|submit|last\\s+date|deadline|due\\s+(?:by|on|date)|extended|postponed|rescheduled)\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern FOUR_DIGIT_YEAR = Pattern.compile("\\b(19|20)\\d{2}\\b");
    private static final long DAY_MS = 24L * 60L * 60L * 1000L;
    private static final int MAX_SENTENCE_LEN = 180;
    private static final long MAX_FUTURE_MS = 365L * DAY_MS;
    private static final long MAX_PAST_MS = 14L * DAY_MS;

    public static final class ExtractedDate {
        public final long deadlineMillis;
        @NonNull
        public final String sourceSentence;
        public final boolean isUnsure;

        public ExtractedDate(long deadlineMillis, @NonNull String sourceSentence, boolean isUnsure) {
            this.deadlineMillis = deadlineMillis;
            this.sourceSentence = sourceSentence;
            this.isUnsure = isUnsure;
        }
    }

    private final Parser nattyParser = new Parser();

    @Nullable
    public ExtractedDate extract(
            @Nullable String subject,
            @Nullable String body,
            long referenceTimeMillis
    ) {
        long anchorMillis = referenceTimeMillis > 0L ? referenceTimeMillis : System.currentTimeMillis();

        ExtractedDate fromSubject = extractFromText(subject, anchorMillis);
        if (fromSubject != null) {
            return fromSubject;
        }
        return extractFromText(body, anchorMillis);
    }

    @Nullable
    private ExtractedDate extractFromText(@Nullable String text, long anchorMillis) {
        if (text == null || text.trim().isEmpty()) {
            return null;
        }
        String[] sentences = SENTENCE_SPLIT.split(text.trim());
        ExtractedDate fallback = null;
        for (String rawSentence : sentences) {
            String sentence = rawSentence.trim();
            if (sentence.isEmpty() || sentence.length() < 4) {
                continue;
            }
            ExtractedDate candidate = parseSentence(sentence, anchorMillis);
            if (candidate == null) {
                continue;
            }
            String lower = sentence.toLowerCase(Locale.ROOT);
            if (KeywordRules.hasActionableKeyword(lower, "")) {
                return candidate;
            }
            if (fallback == null) {
                fallback = candidate;
            }
        }
        return fallback;
    }

    @Nullable
    private ExtractedDate parseSentence(@NonNull String sentence, long anchorMillis) {
        // Handle unambiguous dd/MM(/yyyy) dates common in Indian/UK emails before Natty's US parser.
        ExtractedDate dmy = tryParseDayMonthDate(sentence, anchorMillis);
        if (dmy != null) {
            return dmy;
        }

        List<DateGroup> groups;
        try {
            groups = nattyParser.parse(sentence, new Date(anchorMillis));
        } catch (RuntimeException ignored) {
            return null;
        }
        if (groups == null || groups.isEmpty()) {
            return null;
        }

        for (DateGroup group : groups) {
            List<Date> dates = group.getDates();
            if (dates == null || dates.isEmpty()) {
                continue;
            }
            String matchedText = group.getText() == null ? "" : group.getText().trim();
            if (matchedText.length() < 3) {
                continue;
            }
            long millis = dates.get(0).getTime();
            // Year-less dates earlier in the calendar year roll over only near Dec->Jan or with future wording.
            if (!FOUR_DIGIT_YEAR.matcher(matchedText).find() && millis < anchorMillis - 7L * DAY_MS) {
                ZoneId zone = ZoneId.systemDefault();
                ZonedDateTime anchorZdt = Instant.ofEpochMilli(anchorMillis).atZone(zone);
                ZonedDateTime candZdt = Instant.ofEpochMilli(millis).atZone(zone);
                boolean nearYearBoundary = anchorZdt.getMonthValue() == 12 && candZdt.getMonthValue() == 1;
                if (nearYearBoundary || FUTURE_INTENT_PATTERN.matcher(sentence).find()) {
                    millis = candZdt.plusYears(1).toInstant().toEpochMilli();
                }
            }
            if (!isPlausibleDeadline(millis, anchorMillis)) {
                continue;
            }
            boolean isUnsure = isAmbiguousNumericDate(matchedText) || group.isTimeInferred();
            return new ExtractedDate(millis, trimSentence(sentence), isUnsure);
        }
        return null;
    }

    @Nullable
    private ExtractedDate tryParseDayMonthDate(@NonNull String sentence, long anchorMillis) {
        Matcher matcher = UNAMBIGUOUS_DMY_DATE.matcher(sentence);
        if (!matcher.find()) {
            return null;
        }
        int day = Integer.parseInt(matcher.group(1));
        int month = Integer.parseInt(matcher.group(2));
        ZoneId zone = ZoneId.systemDefault();
        ZonedDateTime anchor = Instant.ofEpochMilli(anchorMillis).atZone(zone);
        int year = anchor.getYear();
        String yearStr = matcher.group(3);
        if (yearStr != null) {
            year = Integer.parseInt(yearStr);
            if (year < 100) {
                year += 2000;
            }
        }
        try {
            LocalDate date = LocalDate.of(year, month, day);
            if (yearStr == null && date.isBefore(anchor.toLocalDate().minusDays(7))) {
                boolean nearYearBoundary = anchor.getMonthValue() == 12 && month == 1;
                if (nearYearBoundary || FUTURE_INTENT_PATTERN.matcher(sentence).find()) {
                    date = date.plusYears(1);
                }
            }
            int[] timeHint = extractExplicitTime(sentence);
            boolean hasExplicitTime = timeHint != null;
            int hour = hasExplicitTime ? timeHint[0] : 23;
            int minute = hasExplicitTime ? timeHint[1] : 59;
            long millis = date.atTime(hour, minute).atZone(zone).toInstant().toEpochMilli();
            if (!isPlausibleDeadline(millis, anchorMillis)) {
                return null;
            }
            return new ExtractedDate(millis, trimSentence(sentence), !hasExplicitTime);
        } catch (RuntimeException ignored) {
            return null;
        }
    }

    @Nullable
    private static int[] extractExplicitTime(@NonNull String sentence) {
        Matcher m12 = EXPLICIT_TIME_12H.matcher(sentence);
        if (m12.find()) {
            int hour = Integer.parseInt(m12.group(1));
            int minute = m12.group(2) != null ? Integer.parseInt(m12.group(2)) : 0;
            String ampm = m12.group(3).toLowerCase(Locale.ROOT);
            if ("pm".equals(ampm) && hour < 12) {
                hour += 12;
            } else if ("am".equals(ampm) && hour == 12) {
                hour = 0;
            }
            return new int[]{hour, minute};
        }
        Matcher m24 = EXPLICIT_TIME_24H.matcher(sentence);
        if (m24.find()) {
            return new int[]{Integer.parseInt(m24.group(1)), Integer.parseInt(m24.group(2))};
        }
        return null;
    }

    private static boolean isAmbiguousNumericDate(@NonNull String matchedText) {
        Matcher matcher = AMBIGUOUS_NUMERIC_DATE.matcher(matchedText);
        if (!matcher.find()) {
            return false;
        }
        int first = Integer.parseInt(matcher.group(1));
        int second = Integer.parseInt(matcher.group(2));
        return first != second;
    }

    private static boolean isPlausibleDeadline(long candidateMillis, long anchorMillis) {
        long delta = candidateMillis - anchorMillis;
        return delta >= -MAX_PAST_MS && delta <= MAX_FUTURE_MS;
    }

    @NonNull
    private static String trimSentence(@NonNull String sentence) {
        String singleLine = sentence.replaceAll("\\s+", " ").trim();
        if (singleLine.length() <= MAX_SENTENCE_LEN) {
            return singleLine;
        }
        return singleLine.substring(0, MAX_SENTENCE_LEN - 1).trim() + "…";
    }
}
