package com.example.mailmind.util;

import org.junit.Test;

import java.time.ZonedDateTime;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

public class DateUtilsTest {

    @Test
    public void formatRelativeOrDate_recentMinutes() {
        long now = ZonedDateTime.parse("2026-12-21T10:00:00Z").toInstant().toEpochMilli();
        assertEquals("Just now", DateUtils.formatRelativeOrDate(now - 15_000L, now));
        assertEquals("5m ago", DateUtils.formatRelativeOrDate(now - 5L * 60_000L, now));
    }

    @Test
    public void formatSyncedAgo_formatsBuckets() {
        long now = 1_000_000_000L;
        assertEquals("Not synced yet", DateUtils.formatSyncedAgo(0L, now));
        assertEquals("Synced just now", DateUtils.formatSyncedAgo(now - 20_000L, now));
        assertEquals("Synced 4 min ago", DateUtils.formatSyncedAgo(now - 4L * 60_000L, now));
        assertEquals("Synced 2h ago", DateUtils.formatSyncedAgo(now - 2L * 3_600_000L, now));
    }

    @Test
    public void parseRfc2822Date_handlesValidAndInvalidInputs() {
        long parsed = DateUtils.parseRfc2822Date("Mon, 21 Dec 2026 03:00:00 +0000 (UTC)");
        assertTrue(parsed > 0L);
        assertEquals(0L, DateUtils.parseRfc2822Date("not a valid date"));
        assertEquals(0L, DateUtils.parseRfc2822Date(null));
    }
}
