package com.example.mailmind.notify;

import android.content.Context;
import android.content.SharedPreferences;

import androidx.annotation.NonNull;

import java.util.Map;

/**
 * Shared deduplication store preventing a reminder event from appearing twice
 * when both local AlarmManager and Firebase Cloud Messaging (FCM) are active.
 */
public final class NotificationDedupStore {

    private static final String PREFS_NAME = "mailmind_notif_dedup";
    private static final long RETENTION_MS = 14L * 24L * 60L * 60L * 1000L;
    private static final long BUCKET_MS = 15L * 60L * 1000L;

    private NotificationDedupStore() {
    }

    @NonNull
    public static String buildKey(long reminderId, @NonNull String eventType, long scheduledForMillis) {
        long bucket = scheduledForMillis > 0L ? (scheduledForMillis / BUCKET_MS) : 0L;
        return reminderId + ":" + eventType.trim().toUpperCase() + ":" + bucket;
    }

    /**
     * Atomically marks an event as delivered.
     * Returns true if this is the first delivery (safe to show notification),
     * or false if the same event was already shown via local alarm or FCM.
     */
    public static synchronized boolean markAndCheckFirst(
            @NonNull Context context,
            long reminderId,
            @NonNull String eventType,
            long scheduledForMillis
    ) {
        SharedPreferences prefs = context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        long now = System.currentTimeMillis();
        String key = buildKey(reminderId, eventType, scheduledForMillis);
        long existing = prefs.getLong(key, 0L);
        if (existing > 0L && (now - existing) < RETENTION_MS) {
            return false;
        }
        SharedPreferences.Editor editor = prefs.edit();
        editor.putLong(key, now);
        // Prune entries older than 14 days so SharedPreferences stays tiny.
        for (Map.Entry<String, ?> entry : prefs.getAll().entrySet()) {
            if (entry.getValue() instanceof Long) {
                long ts = (Long) entry.getValue();
                if ((now - ts) > RETENTION_MS) {
                    editor.remove(entry.getKey());
                }
            }
        }
        editor.apply();
        return true;
    }
}
