package com.example.mailmind.work;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import com.example.mailmind.analysis.TaskTypeClassifier;
import com.example.mailmind.data.db.AppDatabase;
import com.example.mailmind.data.db.NotificationEntry;
import com.example.mailmind.data.db.ReminderDao;
import com.example.mailmind.data.db.ReminderItem;
import com.example.mailmind.notify.NotificationDedupStore;
import com.example.mailmind.notify.NotificationHelper;
import com.example.mailmind.util.Constants;
import com.example.mailmind.util.DateUtils;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class AlarmReceiver extends BroadcastReceiver {

    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) {
            return;
        }
        String action = intent.getAction();
        long reminderId = intent.getLongExtra(Constants.EXTRA_REMINDER_ID, -1L);
        if (reminderId <= 0L) {
            return;
        }

        Context appContext = context.getApplicationContext();
        PendingResult pendingResult = goAsync();

        EXECUTOR.execute(() -> {
            try {
                ReminderDao dao = AppDatabase.getInstance(appContext).reminderDao();
                if (Constants.ACTION_REMINDER_TRIGGER.equals(action)) {
                    String alertKind = intent.getStringExtra(Constants.EXTRA_ALERT_KIND);
                    String offsetLabel = intent.getStringExtra(Constants.EXTRA_OFFSET_LABEL);
                    long scheduledFor = intent.getLongExtra(Constants.EXTRA_SCHEDULED_FOR, 0L);
                    handleTrigger(
                            appContext,
                            dao,
                            reminderId,
                            alertKind == null ? Constants.ALERT_KIND_DUE : alertKind,
                            offsetLabel == null ? "" : offsetLabel,
                            scheduledFor
                    );
                } else if (Constants.ACTION_MARK_DONE.equals(action)) {
                    long now = System.currentTimeMillis();
                    dao.updateStatusWithTimestamp(reminderId, ReminderItem.Status.DONE, now);
                    dao.markNotificationsReadForReminder(reminderId);
                    ReminderScheduler.cancelForReminder(appContext, reminderId);
                    NotificationHelper.cancelAllForReminder(appContext, reminderId);
                } else if (Constants.ACTION_SNOOZE_1H.equals(action)) {
                    long snoozeUntil = System.currentTimeMillis() + Constants.SNOOZE_ONE_HOUR_MS;
                    dao.updateCustomRemindAt(reminderId, snoozeUntil);
                    dao.markNotificationsReadForReminder(reminderId);
                    ReminderItem updated = dao.getByIdSync(reminderId);
                    if (updated != null && updated.status == ReminderItem.Status.ACTIVE) {
                        ReminderScheduler.scheduleForReminder(appContext, updated);
                    }
                    NotificationHelper.cancelAllForReminder(appContext, reminderId);
                } else if (Constants.ACTION_REMOVE_REMINDER.equals(action)) {
                    removeReminderSync(appContext, dao, reminderId);
                }
            } finally {
                pendingResult.finish();
            }
        });
    }

    private static void removeReminderSync(Context appContext, ReminderDao dao, long reminderId) {
        ReminderItem item = dao.getByIdSync(reminderId);
        ReminderScheduler.cancelForReminder(appContext, reminderId);
        NotificationHelper.cancelAllForReminder(appContext, reminderId);
        dao.deleteNotificationsForReminder(reminderId);
        if (item == null) {
            return;
        }
        // Keep a DISMISSED tombstone for EMAIL/SMS items so re-sync never recreates them.
        if (Constants.SOURCE_TYPE_MANUAL.equals(item.sourceType)) {
            dao.deleteById(reminderId);
        } else {
            dao.updateStatusWithTimestamp(reminderId, ReminderItem.Status.DISMISSED, 0L);
        }
    }

    private static void handleTrigger(
            Context appContext,
            ReminderDao dao,
            long reminderId,
            String alertKind,
            String offsetLabel,
            long scheduledForMillis
    ) {
        ReminderItem item = dao.getByIdSync(reminderId);
        if (item == null || item.status != ReminderItem.Status.ACTIVE) {
            return;
        }

        long now = System.currentTimeMillis();
        long dedupTimestamp = scheduledForMillis > 0L ? scheduledForMillis : now;
        // Deduplicate using the intended trigger timestamp and distinct alert kind so
        // nearby reminders (e.g. new-deadline sync vs exact deadline alarm) never collide.
        if (!NotificationDedupStore.markAndCheckFirst(appContext, item.id, alertKind, dedupTimestamp)) {
            return;
        }
        String dueLabel = DateUtils.formatDeadline(item.deadlineMillis, now);
        String messageBody;
        if (Constants.ALERT_KIND_MORNING.equals(alertKind)) {
            messageBody = TaskTypeClassifier.buildMorningMessage(item.taskCategory, item.title, dueLabel);
        } else if (Constants.ALERT_KIND_FOLLOWUP.equals(alertKind)) {
            messageBody = TaskTypeClassifier.buildCompletionCheckQuestion(item.taskCategory, item.title);
        } else if (Constants.ALERT_KIND_SNOOZE.equals(alertKind)) {
            messageBody = "Snoozed reminder · Due " + dueLabel
                    + (item.sender.isEmpty() ? "" : " (" + item.sender + ")");
        } else {
            messageBody = (offsetLabel.isEmpty() ? "Due " : offsetLabel + " · Due ")
                    + dueLabel
                    + (item.sender.isEmpty() ? "" : " (" + item.sender + ")");
        }

        // Persist fired alert so it appears in the in-app Notifications tab.
        NotificationEntry entry = new NotificationEntry();
        entry.reminderId = item.id;
        entry.title = item.title;
        entry.sender = item.sender;
        entry.sourceType = item.sourceType;
        entry.priority = item.priority;
        entry.deadlineMillis = item.deadlineMillis;
        entry.firedAtMillis = now;
        entry.isRead = false;
        entry.message = messageBody;
        dao.insertNotification(entry);

        NotificationHelper.showWhatsAppStyleNotification(appContext, item, alertKind, messageBody);
    }
}
