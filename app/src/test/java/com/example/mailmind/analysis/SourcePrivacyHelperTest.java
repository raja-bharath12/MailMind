package com.example.mailmind.analysis;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.time.Instant;
import java.time.ZoneId;

public class SourcePrivacyHelperTest {

    private static final ZoneId IST = ZoneId.of("Asia/Kolkata");
    private static final long DEC_23_NOON = Instant.parse("2026-12-23T06:30:00Z").toEpochMilli();

    @Test
    public void otpOnlyMessagesAreBlocked() {
        assertTrue(SourcePrivacyHelper.isOtpOnlyMessage("Your OTP is 482910. Valid for 5 minutes."));
        assertTrue(SourcePrivacyHelper.isOtpOnlyMessage("Use verification code 991234 to sign in."));
        assertFalse(SourcePrivacyHelper.isOtpOnlyMessage("Electricity bill of Rs 1240 due on 26 Dec. Pay before midnight."));
    }

    @Test
    public void redactSensitiveStripsOtpPhoneAndLongIds() {
        String cleaned = SourcePrivacyHelper.redactSensitive("Call +91 98765-43210 OTP 482910 ref 123456789012.");
        assertFalse(cleaned.contains("98765"));
        assertFalse(cleaned.contains("482910"));
        assertFalse(cleaned.contains("123456789012"));
        assertTrue(cleaned.contains("[PHONE]"));
        assertTrue(cleaned.contains("[REDACTED]"));
        assertTrue(cleaned.contains("[ID]"));
    }

    @Test
    public void duplicateDetectionMatchesSameDaySimilarTitles() {
        assertTrue(SourcePrivacyHelper.isLikelyDuplicate(
                "Submit DBMS Assignment",
                DEC_23_NOON,
                "DBMS assignment submission reminder",
                DEC_23_NOON + 3_600_000L,
                IST
        ));
        assertFalse(SourcePrivacyHelper.isLikelyDuplicate(
                "Submit DBMS Assignment",
                DEC_23_NOON,
                "Electricity bill payment",
                DEC_23_NOON,
                IST
        ));
        assertFalse(SourcePrivacyHelper.isLikelyDuplicate(
                "Submit DBMS Assignment",
                DEC_23_NOON,
                "Submit DBMS Assignment",
                DEC_23_NOON + 86_400_000L,
                IST
        ));
    }
}
