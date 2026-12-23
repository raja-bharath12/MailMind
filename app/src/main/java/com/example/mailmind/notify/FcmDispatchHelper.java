package com.example.mailmind.notify;

import android.content.Context;

import androidx.annotation.NonNull;

import com.example.mailmind.data.db.AppDatabase;
import com.example.mailmind.data.db.NotificationEntry;
import com.example.mailmind.data.db.ReminderDao;
import com.example.mailmind.data.db.ReminderItem;

/**
 * Shared entry point for server-sent FCM push payloads once Firebase Messaging
 * (`google-services.json`) is connected. Enforces deduplication against AlarmManager
 * and respects existing notification channels and priority routing.
 */
public final class FcmDispatchHelper {

    private FcmDispatchHelper() {
    }

    public static void handleServerPush(
            @NonNull Context context,
            long reminderId,
            @NonNull String eventType,
            long scheduledForMillis,
            @NonNull String title,
            @NonNull String body
    ) {
        if (reminderId <= 0L) {
            return;
        }
        Context appContext = context.getApplicationContext();
        if (!NotificationDedupStore.markAndCheckFirst(appContext, reminderId, eventType, scheduledForMillis)) {
            return;
        }

        ReminderDao dao = AppDatabase.getInstance(appContext).reminderDao();
        ReminderItem item = dao.getByIdSync(reminderId);
        if (item == null || item.status != ReminderItem.Status.ACTIVE) {
            return;
        }

        long now = System.currentTimeMillis();
        NotificationEntry entry = new NotificationEntry();
        entry.reminderId = item.id;
        entry.title = title.isEmpty() ? item.title : title;
        entry.sender = item.sender;
        entry.sourceType = item.sourceType;
        entry.priority = item.priority;
        entry.deadlineMillis = item.deadlineMillis;
        entry.firedAtMillis = now;
        entry.isRead = false;
        entry.message = body;
        dao.insertNotification(entry);

        NotificationHelper.showWhatsAppStyleNotification(appContext, item, eventType, body);
    }
}
