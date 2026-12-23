package com.example.mailmind.source;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.provider.Telephony;
import android.telephony.SmsMessage;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Instant background SMS receiver that wakes up when an SMS arrives —
 * even when MailMind is completely closed or the phone screen is off.
 * Protected by `android.permission.BROADCAST_SMS` so only Android telephony can trigger it.
 * All filtering, OTP blocking, redaction, and Room storage happen 100% on-device.
 */
public class SmsReceiver extends BroadcastReceiver {

    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null || !Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) {
            return;
        }
        SmsMessage[] parts = Telephony.Sms.Intents.getMessagesFromIntent(intent);
        if (parts == null || parts.length == 0) {
            return;
        }

        StringBuilder bodyBuilder = new StringBuilder();
        String sender = "";
        long timestamp = System.currentTimeMillis();
        for (SmsMessage part : parts) {
            if (part == null) continue;
            if (sender.isEmpty() && part.getDisplayOriginatingAddress() != null) {
                sender = part.getDisplayOriginatingAddress();
            }
            if (part.getDisplayMessageBody() != null) {
                bodyBuilder.append(part.getDisplayMessageBody());
            }
            if (part.getTimestampMillis() > 0L) {
                timestamp = part.getTimestampMillis();
            }
        }

        final String finalSender = sender.length() > 80 ? sender.substring(0, 80) : sender;
        String rawText = bodyBuilder.toString().trim();
        final String finalBody = rawText.length() > 4000 ? rawText.substring(0, 4000) : rawText;
        final long finalTimestamp = timestamp;
        final Context appContext = context.getApplicationContext();
        final PendingResult pendingResult = goAsync();

        EXECUTOR.execute(() -> {
            try {
                SmsInboxScanner.processSingleSms(appContext, finalSender, finalBody, finalTimestamp, true);
            } finally {
                pendingResult.finish();
            }
        });
    }
}
