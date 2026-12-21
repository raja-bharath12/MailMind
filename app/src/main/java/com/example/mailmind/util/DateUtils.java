package com.example.mailmind.util;

import androidx.annotation.Nullable;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.Locale;

public final class DateUtils {

    private static final long MINUTE_MS = 60_000L;
    private static final long HOUR_MS = 60L * MINUTE_MS;
    private static final long DAY_MS = 24L * HOUR_MS;

    private static final DateTimeFormatter TIME_FMT =
            DateTimeFormatter.ofPattern("h:mm a", Locale.getDefault());
    private static final DateTimeFormatter MONTH_DAY_FMT =
            DateTimeFormatter.ofPattern("MMM d", Locale.getDefault());
    private static final DateTimeFormatter MONTH_DAY_YEAR_FMT =
            DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.getDefault());
    private static final DateTimeFormatter DATE_TIME_FMT =
            DateTimeFormatter.ofPattern("MMM d, h:mm a", Locale.getDefault());
    private static final DateTimeFormatter DATE_TIME_YEAR_FMT =
            DateTimeFormatter.ofPattern("MMM d, yyyy, h:mm a", Locale.getDefault());

    private static final DateTimeFormatter[] RFC_2822_FORMATTERS = new DateTimeFormatter[]{
            DateTimeFormatter.RFC_1123_DATE_TIME,
            DateTimeFormatter.ofPattern("EEE, d MMM yyyy HH:mm:ss Z", Locale.ENGLISH),
            DateTimeFormatter.ofPattern("d MMM yyyy HH:mm:ss Z", Locale.ENGLISH)
    };

    private DateUtils() {
    }

    public static String formatRelativeOrDate(long epochMillis, long nowMillis) {
        if (epochMillis <= 0L) {
            return "";
        }
        ZoneId zone = ZoneId.systemDefault();
        ZonedDateTime messageTime = Instant.ofEpochMilli(epochMillis).atZone(zone);
        ZonedDateTime nowTime = Instant.ofEpochMilli(nowMillis).atZone(zone);

        long diffMs = nowMillis - epochMillis;
        if (diffMs >= 0L) {
            if (diffMs < MINUTE_MS) {
                return "Just now";
            }
            if (diffMs < HOUR_MS) {
                return (diffMs / MINUTE_MS) + "m ago";
            }
            LocalDate msgDate = messageTime.toLocalDate();
            LocalDate today = nowTime.toLocalDate();
            if (msgDate.equals(today)) {
                return TIME_FMT.format(messageTime);
            }
            if (msgDate.equals(today.minusDays(1))) {
                return "Yesterday";
            }
        }
        if (messageTime.getYear() == nowTime.getYear()) {
            return MONTH_DAY_FMT.format(messageTime);
        }
        return MONTH_DAY_YEAR_FMT.format(messageTime);
    }

    public static String formatDeadline(long deadlineMillis, long nowMillis) {
        if (deadlineMillis <= 0L) {
            return "";
        }
        ZoneId zone = ZoneId.systemDefault();
        ZonedDateTime due = Instant.ofEpochMilli(deadlineMillis).atZone(zone);
        ZonedDateTime now = Instant.ofEpochMilli(nowMillis).atZone(zone);
        LocalDate dueDate = due.toLocalDate();
        LocalDate today = now.toLocalDate();

        if (dueDate.equals(today)) {
            return "Today, " + TIME_FMT.format(due);
        }
        if (dueDate.equals(today.plusDays(1))) {
            return "Tomorrow, " + TIME_FMT.format(due);
        }
        if (dueDate.equals(today.minusDays(1))) {
            return "Yesterday, " + TIME_FMT.format(due);
        }
        if (due.getYear() == now.getYear()) {
            return DATE_TIME_FMT.format(due);
        }
        return DATE_TIME_YEAR_FMT.format(due);
    }

    public static String formatCountdown(long targetMillis, long nowMillis) {
        if (targetMillis <= 0L) {
            return "";
        }
        long diff = targetMillis - nowMillis;
        boolean overdue = diff < 0L;
        long absMs = Math.abs(diff);

        if (absMs < MINUTE_MS) {
            long sec = absMs / 1000L;
            return overdue ? sec + "s ago" : "in " + sec + "s";
        }
        if (absMs < HOUR_MS) {
            long mins = absMs / MINUTE_MS;
            return overdue ? mins + "m ago" : "in " + mins + "m";
        }
        if (absMs < DAY_MS * 2L) {
            long hrs = absMs / HOUR_MS;
            long mins = (absMs % HOUR_MS) / MINUTE_MS;
            String span = mins > 0 ? hrs + "h " + mins + "m" : hrs + "h";
            return overdue ? span + " ago" : "in " + span;
        }
        long days = absMs / DAY_MS;
        return overdue ? days + "d ago" : "in " + days + "d";
    }

    public static String formatSyncedAgo(long syncedAtMillis, long nowMillis) {
        if (syncedAtMillis <= 0L) {
            return "Not synced yet";
        }
        long diffMs = Math.max(0L, nowMillis - syncedAtMillis);
        if (diffMs < MINUTE_MS) {
            return "Synced just now";
        }
        if (diffMs < HOUR_MS) {
            long minutes = diffMs / MINUTE_MS;
            return "Synced " + minutes + " min ago";
        }
        if (diffMs < DAY_MS) {
            long hours = diffMs / HOUR_MS;
            return "Synced " + hours + "h ago";
        }
        return "Synced " + formatRelativeOrDate(syncedAtMillis, nowMillis);
    }

    public static long endOfTodayMillis(long nowMillis) {
        ZoneId zone = ZoneId.systemDefault();
        LocalDate tomorrow = Instant.ofEpochMilli(nowMillis).atZone(zone).toLocalDate().plusDays(1);
        return tomorrow.atStartOfDay(zone).toInstant().toEpochMilli() - 1L;
    }

    public static long endOfWeekMillis(long nowMillis) {
        return nowMillis + 7L * DAY_MS;
    }

    public static long parseRfc2822Date(@Nullable String rawHeader) {
        if (rawHeader == null) {
            return 0L;
        }
        String cleaned = rawHeader.replaceAll("\\s*\\([^)]*\\)\\s*$", "").trim();
        if (cleaned.isEmpty()) {
            return 0L;
        }
        for (DateTimeFormatter formatter : RFC_2822_FORMATTERS) {
            try {
                return ZonedDateTime.parse(cleaned, formatter).toInstant().toEpochMilli();
            } catch (DateTimeParseException ignored) {
                // Try next format.
            }
        }
        return 0L;
    }
}
