package com.example.mailmind.source;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class SmsInboxScannerTest {

    @Test
    public void masksRawPhoneNumbersAndPreservesBusinessSenderIds() {
        assertEquals("SMS Sender", SmsInboxScanner.formatSenderLabel("+919876543210"));
        assertEquals("SMS Sender", SmsInboxScanner.formatSenderLabel("98765 43210"));
        assertEquals("VK-TNEB", SmsInboxScanner.formatSenderLabel("VK-TNEB"));
        assertEquals("SMS", SmsInboxScanner.formatSenderLabel("   "));
    }

    @Test
    public void buildsCompactCandidateTitle() {
        assertEquals(
                "Electricity bill due on 28 Dec",
                SmsInboxScanner.buildCandidateTitle("VK-TNEB", "Electricity bill due on 28 Dec")
        );
        String longText = "Your university placement cell online assessment link closes tomorrow at 5 PM sharp on the portal please complete it.";
        String title = SmsInboxScanner.buildCandidateTitle("CLG", longText);
        assertTrue(title.length() <= 80);
        assertTrue(title.endsWith("…"));
    }
}
