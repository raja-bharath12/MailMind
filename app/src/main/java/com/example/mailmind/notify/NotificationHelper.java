package com.example.mailmind.notify;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.Person;
import androidx.core.content.ContextCompat;

import com.example.mailmind.R;
import com.example.mailmind.analysis.TaskTypeClassifier;
import com.example.mailmind.data.db.ReminderItem;
import com.example.mailmind.ui.detail.DetailActivity;
import com.example.mailmind.util.Constants;
import com.example.mailmind.work.AlarmReceiver;

public final class NotificationHelper {

    private static final long[] HEADS_UP_VIBRATION = new long[]{0L, 220L, 120L, 220L};

    private NotificationHelper() {
    }

    public static void createNotificationChannels(@NonNull Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) {
            return;
        }

        // High-importance channel configured for WhatsApp-style heads-up banner, sound, and vibration.
        NotificationChannel highChannel = new NotificationChannel(
                Constants.CHANNEL_HIGH_ID,
                context.getString(R.string.channel_high_name),
                NotificationManager.IMPORTANCE_HIGH
        );
        highChannel.setDescription(context.getString(R.string.channel_high_desc));
        highChannel.enableVibration(true);
        highChannel.setVibrationPattern(HEADS_UP_VIBRATION);
        highChannel.enableLights(true);
        highChannel.setSound(
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
                new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION_COMMUNICATION_INSTANT)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
        );

        NotificationChannel normalChannel = new NotificationChannel(
                Constants.CHANNEL_NORMAL_ID,
                context.getString(R.string.channel_normal_name),
                NotificationManager.IMPORTANCE_DEFAULT
        );
        normalChannel.setDescription(context.getString(R.string.channel_normal_desc));

        NotificationChannel digestChannel = new NotificationChannel(
                Constants.CHANNEL_DIGEST_ID,
                context.getString(R.string.channel_digest_name),
                NotificationManager.IMPORTANCE_LOW
        );
        digestChannel.setDescription(context.getString(R.string.channel_digest_desc));

        manager.createNotificationChannel(highChannel);
        manager.createNotificationChannel(normalChannel);
        manager.createNotificationChannel(digestChannel);
    }

    public static boolean canPostNotifications(@NonNull Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
                    == PackageManager.PERMISSION_GRANTED;
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled();
    }

    public static void showWhatsAppStyleNotification(
            @NonNull Context context,
            @NonNull ReminderItem item,
            @NonNull String alertKind,
            @NonNull String messageBody
    ) {
        createNotificationChannels(context);
        if (!canPostNotifications(context)) {
            return;
        }

        int notificationId = notificationIdForReminder(item.id, alertKind);
        String senderLabel = buildHeaderLabel(item, alertKind);

        Intent openDetailIntent = new Intent(context, DetailActivity.class)
                .putExtra(Constants.EXTRA_REMINDER_ID, item.id)
                .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentPendingIntent = PendingIntent.getActivity(
                context,
                notificationId,
                openDetailIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        PendingIntent doneIntent = actionBroadcast(context, Constants.ACTION_MARK_DONE, item.id, notificationId, 100_000);
        PendingIntent snoozeIntent = actionBroadcast(context, Constants.ACTION_SNOOZE_1H, item.id, notificationId, 200_000);
        PendingIntent removeIntent = actionBroadcast(context, Constants.ACTION_REMOVE_REMINDER, item.id, notificationId, 300_000);

        Person senderPerson = new Person.Builder()
                .setName(senderLabel)
                .setKey(item.sourceType + ":" + item.id)
                .build();
        Person selfPerson = new Person.Builder().setName("You").build();

        NotificationCompat.MessagingStyle messagingStyle = new NotificationCompat.MessagingStyle(selfPerson)
                .setConversationTitle(item.title)
                .addMessage(messageBody, System.currentTimeMillis(), senderPerson);

        String doneLabel = Constants.ALERT_KIND_FOLLOWUP.equals(alertKind)
                ? context.getString(R.string.action_yes_completed)
                : context.getString(R.string.action_done);

        String channelId;
        int compatPriority;
        if (Constants.ALERT_KIND_MORNING.equals(alertKind)
                && item.priority == com.example.mailmind.analysis.PriorityScorer.Priority.LOW) {
            channelId = Constants.CHANNEL_DIGEST_ID;
            compatPriority = NotificationCompat.PRIORITY_LOW;
        } else if (item.priority == com.example.mailmind.analysis.PriorityScorer.Priority.HIGH
                || Constants.ALERT_KIND_FOLLOWUP.equals(alertKind)) {
            channelId = Constants.CHANNEL_HIGH_ID;
            compatPriority = NotificationCompat.PRIORITY_MAX;
        } else if (item.priority == com.example.mailmind.analysis.PriorityScorer.Priority.LOW) {
            channelId = Constants.CHANNEL_DIGEST_ID;
            compatPriority = NotificationCompat.PRIORITY_LOW;
        } else {
            channelId = Constants.CHANNEL_NORMAL_ID;
            compatPriority = NotificationCompat.PRIORITY_DEFAULT;
        }

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, channelId)
                .setSmallIcon(R.drawable.ic_bell)
                .setColor(ContextCompat.getColor(context, R.color.color_primary))
                .setContentTitle(senderLabel)
                .setContentText(messageBody)
                .setStyle(messagingStyle)
                .setPriority(compatPriority)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setContentIntent(contentPendingIntent)
                .addAction(0, doneLabel, doneIntent)
                .addAction(0, context.getString(R.string.action_snooze_1h), snoozeIntent)
                .addAction(0, context.getString(R.string.action_remove), removeIntent);

        if (Constants.CHANNEL_HIGH_ID.equals(channelId)) {
            builder.setDefaults(NotificationCompat.DEFAULT_ALL)
                    .setVibrate(HEADS_UP_VIBRATION);
        }

        NotificationManagerCompat.from(context).notify(notificationId, builder.build());
    }

    public static void cancelNotification(@NonNull Context context, int notificationId) {
        NotificationManagerCompat.from(context).cancel(notificationId);
    }

    public static void cancelAllForReminder(@NonNull Context context, long reminderId) {
        for (String kind : new String[]{
                Constants.ALERT_KIND_MORNING,
                Constants.ALERT_KIND_DUE,
                Constants.ALERT_KIND_FOLLOWUP
        }) {
            cancelNotification(context, notificationIdForReminder(reminderId, kind));
        }
    }

    public static int notificationIdForReminder(long reminderId, @NonNull String alertKind) {
        int kindOffset = Constants.ALERT_KIND_MORNING.equals(alertKind) ? 1
                : (Constants.ALERT_KIND_FOLLOWUP.equals(alertKind) ? 2 : 0);
        return (int) ((Math.abs(reminderId) % 30_000L) * 3L + kindOffset) + 1000;
    }

    @NonNull
    private static String buildHeaderLabel(@NonNull ReminderItem item, @NonNull String alertKind) {
        String category = TaskTypeClassifier.displayLabel(item.taskCategory);
        if (Constants.ALERT_KIND_MORNING.equals(alertKind)) {
            return "MailMind · Morning " + category;
        }
        if (Constants.ALERT_KIND_FOLLOWUP.equals(alertKind)) {
            return "MailMind · Completed?";
        }
        if (Constants.ALERT_KIND_SNOOZE.equals(alertKind)) {
            return "MailMind · Snoozed " + category;
        }
        if (Constants.ALERT_KIND_NEW_DEADLINE.equals(alertKind)) {
            return "MailMind · New " + category;
        }
        return "MailMind · " + category + " Due";
    }

    private static PendingIntent actionBroadcast(
            @NonNull Context context,
            @NonNull String action,
            long reminderId,
            int notificationId,
            int offset
    ) {
        Intent intent = new Intent(context, AlarmReceiver.class)
                .setAction(action)
                .putExtra(Constants.EXTRA_REMINDER_ID, reminderId)
                .putExtra(Constants.EXTRA_NOTIFICATION_ID, notificationId);
        return PendingIntent.getBroadcast(
                context,
                notificationId + offset,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }
}
