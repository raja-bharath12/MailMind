package com.example.mailmind.ui.share;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

import com.example.mailmind.analysis.DateExtractor;
import com.example.mailmind.analysis.SourcePrivacyHelper;
import com.example.mailmind.analysis.TaskTypeClassifier;
import com.example.mailmind.ui.edit.EditReminderActivity;
import com.example.mailmind.util.Constants;

/**
 * Handles Android "Share to MailMind" (`ACTION_SEND` text/plain).
 * Extracts a candidate date, category, and OTP-redacted note on-device,
 * then opens EditReminderActivity pre-filled for explicit user review.
 */
public class ShareReceiverActivity extends Activity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Intent incoming = getIntent();
        if (incoming != null && Intent.ACTION_SEND.equals(incoming.getAction())
                && "text/plain".equals(incoming.getType())) {
            String subject = truncate(safe(incoming.getStringExtra(Intent.EXTRA_SUBJECT)), 200);
            String sharedText = truncate(safe(incoming.getStringExtra(Intent.EXTRA_TEXT)), 4000);

            long now = System.currentTimeMillis();
            DateExtractor.ExtractedDate extracted = new DateExtractor().extract(subject, sharedText, now);
            String title = SourcePrivacyHelper.redactSensitive(subject.isEmpty() ? firstLine(sharedText) : subject);
            if (title.length() > 80) {
                title = title.substring(0, 79).trim() + "…";
            }
            String note = SourcePrivacyHelper.redactSensitive(
                    extracted != null ? extracted.sourceSentence : truncate(sharedText, 180)
            );
            String category = TaskTypeClassifier.classify(title, note);

            Intent edit = new Intent(this, EditReminderActivity.class);
            edit.putExtra(Constants.EXTRA_PREFILL_TITLE, title);
            edit.putExtra(Constants.EXTRA_PREFILL_SENDER, "Shared text");
            edit.putExtra(Constants.EXTRA_PREFILL_NOTE, note);
            edit.putExtra(Constants.EXTRA_PREFILL_CATEGORY, category);
            if (extracted != null) {
                edit.putExtra(Constants.EXTRA_PREFILL_DEADLINE, extracted.deadlineMillis);
            }
            startActivity(edit);
        }
        finish();
    }

    private static String safe(String s) {
        return s == null ? "" : s.trim();
    }

    private static String firstLine(String s) {
        if (s.isEmpty()) return "Shared reminder";
        int nl = s.indexOf('\n');
        return (nl >= 0 ? s.substring(0, nl) : s).trim();
    }

    private static String truncate(String s, int maxLen) {
        return s.length() <= maxLen ? s : s.substring(0, maxLen - 1).trim() + "…";
    }
}
