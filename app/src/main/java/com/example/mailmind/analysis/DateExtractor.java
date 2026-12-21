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
            // Year-less dates earlier in the calendar year (e.g. "03/04" received in Dec) refer to next year.
            if (!FOUR_DIGIT_YEAR.matcher(matchedText).find() && millis < anchorMillis - 7L * DAY_MS) {
                ZoneId zone = ZoneId.systemDefault();
                millis = Instant.ofEpochMilli(millis).atZone(zone).plusYears(1).toInstant().toEpochMilli();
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
                date = date.plusYears(1);
            }
            long millis = date.atTime(9, 0).atZone(zone).toInstant().toEpochMilli();
            if (!isPlausibleDeadline(millis, anchorMillis)) {
                return null;
            }
            return new ExtractedDate(millis, trimSentence(sentence), true);
        } catch (RuntimeException ignored) {
            return null;
        }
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
