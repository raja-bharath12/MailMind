package com.example.mailmind.analysis;

import org.junit.Test;

import java.time.ZonedDateTime;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public class DateExtractorTest {

    private final DateExtractor extractor = new DateExtractor();
    private final long anchor = ZonedDateTime.parse("2026-12-21T09:00:00+05:30").toInstant().toEpochMilli();

    @Test
    public void extract_detectsTomorrowWithExplicitTime() {
        DateExtractor.ExtractedDate result = extractor.extract(
                "Internship form",
                "Hello students. Last date to submit the form is tomorrow 5 pm. Thanks.",
                anchor
        );
        assertNotNull(result);
        assertTrue(result.sourceSentence.toLowerCase().contains("tomorrow 5 pm"));
        assertTrue(result.deadlineMillis > anchor);
        assertFalse(result.isUnsure);
    }

    @Test
    public void extract_detectsUnambiguousDayMonthYearDate() {
        DateExtractor.ExtractedDate result = extractor.extract(
                "Fee Payment",
                "Please pay your semester tuition before 28/12/2026 to avoid late fees.",
                anchor
        );
        assertNotNull(result);
        assertTrue(result.deadlineMillis > anchor);
        assertTrue(result.sourceSentence.contains("28/12/2026"));
    }

    @Test
    public void extract_flagsAmbiguousNumericDateAsUnsure() {
        DateExtractor.ExtractedDate result = extractor.extract(
                "Exam registration",
                "Submit your application deadline is 03/04.",
                anchor
        );
        assertNotNull(result);
        assertTrue(result.isUnsure);
    }

    @Test
    public void extract_preservesExplicitTimeOnDayMonthDate() {
        DateExtractor.ExtractedDate result = extractor.extract(
                "DBMS assignment",
                "Submit the assignment before 28/12/2026 at 5:30 PM on the portal.",
                anchor
        );
        assertNotNull(result);
        java.time.ZonedDateTime parsed = java.time.Instant.ofEpochMilli(result.deadlineMillis)
                .atZone(java.time.ZoneId.systemDefault());
        assertEquals(2026, parsed.getYear());
        assertEquals(12, parsed.getMonthValue());
        assertEquals(28, parsed.getDayOfMonth());
        assertEquals(17, parsed.getHour());
        assertEquals(30, parsed.getMinute());
        assertFalse(result.isUnsure);
    }

    @Test
    public void extract_returnsNullWhenNoDatePresent() {
        DateExtractor.ExtractedDate result = extractor.extract(
                "Welcome to the club",
                "We are happy to have you join our community this semester.",
                anchor
        );
        assertNull(result);
    }
}
