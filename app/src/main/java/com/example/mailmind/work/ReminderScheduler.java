package com.example.mailmind.work;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Log;

import androidx.annotation.NonNull;

import com.example.mailmind.data.db.AppDatabase;
import com.example.mailmind.data.db.ReminderItem;
import com.example.mailmind.util.Constants;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.List;

public final class ReminderScheduler {

    private static final String TAG = "ReminderScheduler";
    private static final int SLOT_CUSTOM = 0;
    private static final int SLOT_MORNING = 1;
    private static final int SLOT_ONE_DAY = 2;
    private static final int SLOT_TWO_HOURS = 3;
    private static final int SLOT_AT_DEADLINE = 4;
    private static final int SLOT_FOLLOWUP = 5;

    private ReminderScheduler() {
    }

    public static long computeMorning630Millis(long deadlineMillis, @NonNull ZoneId zoneId) {
        LocalDate dueDate = Instant.ofEpochMilli(deadlineMillis).atZone(zoneId).toLocalDate();
        return dueDate.atTime(LocalTime.of(Constants.MORNING_HOUR, Constants.MORNING_MINUTE))
                .atZone(zoneId)
                .toInstant()
                .toEpochMilli();
    }

    public static void scheduleForReminder(@NonNull Context context, @NonNull ReminderItem item) {
        cancelForReminder(context, item.id);
        if (item.status != ReminderItem.Status.ACTIVE) {
            return;
        }
        long now = System.currentTimeMillis();

        // Follow-up completion check (asks by assessment/interview/task name after deadline).
        if (item.followupCheckEnabled) {
            long followupTime = Math.max(item.deadlineMillis, item.customRemindAtMillis)
                    + Constants.FOLLOWUP_AFTER_DEADLINE_MS;
            if (followupTime > now) {
                scheduleExactOrFallback(
                        context,
                        item.id,
                        SLOT_FOLLOWUP,
                        followupTime,
                        Constants.ALERT_KIND_FOLLOWUP,
                        "Completion check"
                );
            }
        }

        if (item.customRemindAtMillis > now) {
            scheduleExactOrFallback(
                    context,
                    item.id,
                    SLOT_CUSTOM,
                    item.customRemindAtMillis,
                    Constants.ALERT_KIND_SNOOZE,
                    "Snoozed reminder"
            );
            return;
        }

        if (item.morningReminderEnabled) {
            long morningMillis = computeMorning630Millis(item.deadlineMillis, ZoneId.systemDefault());
            if (morningMillis > now && morningMillis < item.deadlineMillis) {
                scheduleExactOrFallback(
                        context,
                        item.id,
                        SLOT_MORNING,
                        morningMillis,
                        Constants.ALERT_KIND_MORNING,
                        "Morning 6:30 AM"
                );
            }
        }

        long oneDayBefore = item.deadlineMillis - Constants.OFFSET_ONE_DAY_MS;
        if (oneDayBefore > now) {
            scheduleExactOrFallback(
                    context,
                    item.id,
                    SLOT_ONE_DAY,
                    oneDayBefore,
                    Constants.ALERT_KIND_ONE_DAY,
                    "In 1 day"
            );
        }

        long twoHoursBefore = item.deadlineMillis - Constants.OFFSET_TWO_HOURS_MS;
        if (twoHoursBefore > now) {
            scheduleExactOrFallback(
                    context,
                    item.id,
                    SLOT_TWO_HOURS,
                    twoHoursBefore,
                    Constants.ALERT_KIND_TWO_HOURS,
                    "In 2 hours"
            );
        }

        // Always schedule the exact deadline alert regardless of earlier advance reminders.
        if (item.deadlineMillis > now) {
            scheduleExactOrFallback(
                    context,
                    item.id,
                    SLOT_AT_DEADLINE,
                    item.deadlineMillis,
                    Constants.ALERT_KIND_AT_DEADLINE,
                    "Due now"
            );
        }
    }

    public static void cancelForReminder(@NonNull Context context, long reminderId) {
        AlarmManager alarmManager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarmManager == null) {
            return;
        }
        for (int slot : new int[]{SLOT_CUSTOM, SLOT_MORNING, SLOT_ONE_DAY, SLOT_TWO_HOURS, SLOT_AT_DEADLINE, SLOT_FOLLOWUP}) {
            PendingIntent pendingIntent = buildPendingIntent(
                    context,
                    reminderId,
                    slot,
                    Constants.ALERT_KIND_DUE,
                    "",
                    0L,
                    PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE
            );
            if (pendingIntent != null) {
                alarmManager.cancel(pendingIntent);
                pendingIntent.cancel();
            }
        }
    }

    public static void rescheduleAllActive(@NonNull Context context) {
        List<ReminderItem> active = AppDatabase.getInstance(context)
                .reminderDao()
                .getActiveRemindersSync();
        for (ReminderItem item : active) {
            scheduleForReminder(context, item);
        }
    }

    private static void scheduleExactOrFallback(
            @NonNull Context context,
            long reminderId,
            int slot,
            long triggerAtMillis,
            @NonNull String alertKind,
            @NonNull String offsetLabel
    ) {
        AlarmManager alarmManager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarmManager == null) {
            return;
        }
        PendingIntent pendingIntent = buildPendingIntent(
                context,
                reminderId,
                slot,
                alertKind,
                offsetLabel,
                triggerAtMillis,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        if (pendingIntent == null) {
            return;
        }

        boolean canExact = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            canExact = alarmManager.canScheduleExactAlarms();
        }
        try {
            if (canExact) {
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pendingIntent);
            } else {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pendingIntent);
            }
        } catch (SecurityException e) {
            Log.w(TAG, "Exact alarm permission unavailable; using inexact fallback");
            alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pendingIntent);
        }
    }

    private static PendingIntent buildPendingIntent(
            @NonNull Context context,
            long reminderId,
            int slot,
            @NonNull String alertKind,
            @NonNull String offsetLabel,
            long scheduledForMillis,
            int flags
    ) {
        Intent intent = new Intent(context, AlarmReceiver.class)
                .setAction(Constants.ACTION_REMINDER_TRIGGER)
                .putExtra(Constants.EXTRA_REMINDER_ID, reminderId)
                .putExtra(Constants.EXTRA_ALERT_KIND, alertKind)
                .putExtra(Constants.EXTRA_OFFSET_LABEL, offsetLabel)
                .putExtra(Constants.EXTRA_SCHEDULED_FOR, scheduledForMillis);
        int requestCode = (int) ((Math.abs(reminderId) % 200_000L) * 10L + slot);
        return PendingIntent.getBroadcast(context, requestCode, intent, flags);
    }
}
