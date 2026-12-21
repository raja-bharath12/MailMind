package com.example.mailmind.data.gmail;

import com.example.mailmind.source.RawMessage;
import com.example.mailmind.util.Constants;

import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class MessageParserTest {

    @Test
    public void parseMetadataToRawMessage_extractsHeadersAndLabels() {
        GmailModels.MessageResponse msg = new GmailModels.MessageResponse();
        msg.id = "abc123";
        msg.internalDate = "1734700000000";
        msg.labelIds = Arrays.asList("INBOX", "IMPORTANT", "UNREAD");

        GmailModels.Header from = new GmailModels.Header();
        from.name = "from";
        from.value = "\"Placement Cell\" <placement@college.edu>";

        GmailModels.Header subject = new GmailModels.Header();
        subject.name = "Subject";
        subject.value = "Submit internship form by tomorrow 5 PM";

        GmailModels.Payload payload = new GmailModels.Payload();
        payload.headers = Arrays.asList(from, subject);
        msg.payload = payload;

        RawMessage raw = MessageParser.parseMetadataToRawMessage(msg, "student@college.edu");

        assertEquals("abc123", raw.getExternalId());
        assertEquals("\"Placement Cell\" <placement@college.edu>", raw.getSender());
        assertEquals("Submit internship form by tomorrow 5 PM", raw.getSubject());
        assertEquals("", raw.getBody());
        assertEquals(1734700000000L, raw.getReceivedAtMillis());
        assertEquals(Constants.SOURCE_TYPE_EMAIL, raw.getSourceType());
        assertEquals("student@college.edu", raw.getSourceId());
        assertTrue(MessageParser.hasLabel(raw.getLabels(), "IMPORTANT"));
        assertFalse(MessageParser.hasLabel(raw.getLabels(), "STARRED"));
    }

    @Test
    public void parseFullToRawMessage_prefersPlainTextAndStripsHtmlFallback() {
        GmailModels.MessageResponse plainMsg = new GmailModels.MessageResponse();
        plainMsg.id = "p1";
        GmailModels.Payload plainPart = new GmailModels.Payload();
        plainPart.mimeType = "text/plain";
        plainPart.body = new GmailModels.Body();
        plainPart.body.data = encodeUrl("Submit report by Friday 5 PM.");

        GmailModels.Payload htmlPart = new GmailModels.Payload();
        htmlPart.mimeType = "text/html";
        htmlPart.body = new GmailModels.Body();
        htmlPart.body.data = encodeUrl("<div><b>Ignored HTML</b></div>");

        plainMsg.payload = new GmailModels.Payload();
        plainMsg.payload.mimeType = "multipart/alternative";
        plainMsg.payload.parts = Arrays.asList(htmlPart, plainPart);

        assertEquals("Submit report by Friday 5 PM.",
                MessageParser.parseFullToRawMessage(plainMsg, "u@e.com").getBody());

        GmailModels.MessageResponse htmlOnly = new GmailModels.MessageResponse();
        htmlOnly.id = "h1";
        htmlOnly.payload = new GmailModels.Payload();
        htmlOnly.payload.mimeType = "text/html";
        htmlOnly.payload.body = new GmailModels.Body();
        htmlOnly.payload.body.data = encodeUrl(
                "<html><style>body{color:red}</style><body><p>Fee due&nbsp;Dec 28.</p></body></html>"
        );
        assertEquals("Fee due Dec 28.",
                MessageParser.parseFullToRawMessage(htmlOnly, "u@e.com").getBody());
    }

    @Test
    public void parseMetadataToRawMessage_fallsBackToDateHeader() {
        GmailModels.MessageResponse msg = new GmailModels.MessageResponse();
        msg.id = "msg-2";
        msg.internalDate = null;

        GmailModels.Header date = new GmailModels.Header();
        date.name = "Date";
        date.value = "Mon, 21 Dec 2026 08:30:00 +0530 (IST)";

        GmailModels.Payload payload = new GmailModels.Payload();
        payload.headers = Collections.singletonList(date);
        msg.payload = payload;

        RawMessage raw = MessageParser.parseMetadataToRawMessage(msg, "user@example.com");
        assertTrue(raw.getReceivedAtMillis() > 0L);
    }

    @Test
    public void extractSenderDisplay_handlesFormats() {
        assertEquals("Placement Cell",
                MessageParser.extractSenderDisplay("\"Placement Cell\" <placement@college.edu>"));
        assertEquals("Bank Alerts",
                MessageParser.extractSenderDisplay("Bank Alerts <alerts@bank.example>"));
        assertEquals("alerts@bank.example",
                MessageParser.extractSenderDisplay("<alerts@bank.example>"));
        assertEquals("plain@example.com",
                MessageParser.extractSenderDisplay("plain@example.com"));
        assertEquals("", MessageParser.extractSenderDisplay("   "));
        assertEquals("", MessageParser.extractSenderDisplay(null));
    }

    private static String encodeUrl(String text) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(text.getBytes(StandardCharsets.UTF_8));
    }
}
