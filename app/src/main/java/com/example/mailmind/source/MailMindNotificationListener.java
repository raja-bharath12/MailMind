package com.example.mailmind.source;

import android.app.Notification;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import androidx.annotation.NonNull;

import com.example.mailmind.analysis.DateExtractor;
import com.example.mailmind.analysis.KeywordRules;
import com.example.mailmind.analysis.PriorityScorer;
import com.example.mailmind.analysis.SourcePrivacyHelper;
import com.example.mailmind.analysis.TaskTypeClassifier;
import com.example.mailmind.data.db.AppDatabase;
import com.example.mailmind.data.db.ReminderDao;
import com.example.mailmind.data.db.ReminderItem;
import com.example.mailmind.util.Constants;
import com.example.mailmind.work.ReminderScheduler;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.ZoneId;
import java.util.Collections;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * On-device NotificationListenerService strictly limited to apps selected by the user
 * (including SMS apps). Filters OTPs and non-task chatter locally, merges duplicates
 * against Room reminders, and stores only the redacted deadline line — never full messages.
 */
public class MailMindNotificationListener extends NotificationListenerService {

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final DateExtractor dateExtractor = new DateExtractor();

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null || sbn.getNotification() == null) {
            return;
        }
        String pkg = sbn.getPackageName();
        if (pkg == null || pkg.isEmpty() || pkg.equals(getPackageName())) {
            return;
        }

        SharedPreferences prefs = getSharedPreferences(Constants.PREFS_SOURCES, Context.MODE_PRIVATE);
        Set<String> allowed = prefs.getStringSet(Constants.KEY_SELECTED_APPS, Collections.emptySet());
        if (allowed == null || !allowed.contains(pkg)) {
            return;
        }

        Bundle extras = sbn.getNotification().extras;
        if (extras == null) {
            return;
        }
        String title = safeString(extras.getCharSequence(Notification.EXTRA_TITLE));
        String text = safeString(extras.getCharSequence(Notification.EXTRA_BIG_TEXT));
        if (text.isEmpty()) {
            text = safeString(extras.getCharSequence(Notification.EXTRA_TEXT));
        }
        if (title.isEmpty() && text.isEmpty()) {
            return;
        }

        String combined = (title + ". " + text).trim();
        if (SourcePrivacyHelper.isOtpOnlyMessage(combined)) {
            return;
        }

        int keywordScore = KeywordRules.score(title, text);
        if (keywordScore == KeywordRules.SCORE_NONE) {
            return;
        }

        long now = System.currentTimeMillis();
        DateExtractor.ExtractedDate extracted = dateExtractor.extract(title, text, now);
        if (extracted == null) {
            return;
        }

        String appLabel = resolveAppLabel(pkg);
        String redactedSentence = SourcePrivacyHelper.redactSensitive(extracted.sourceSentence);
        String redactedTitle = SourcePrivacyHelper.redactSensitive(title.isEmpty() ? appLabel + " deadline" : title);
        if (redactedTitle.length() > 80) {
            redactedTitle = redactedTitle.substring(0, 79).trim() + "…";
        }
        String category = TaskTypeClassifier.classify(redactedTitle, redactedSentence);
        String externalId = buildExternalKey(pkg, redactedTitle, extracted.deadlineMillis);
        PriorityScorer.ScoreResult scored = PriorityScorer.score(extracted.deadlineMillis, now, 10, keywordScore, 0);

        final String finalTitle = redactedTitle;
        final String finalSentence = redactedSentence;
        final String finalPkg = pkg;
        final String finalAppLabel = appLabel;

        executor.execute(() -> {
            ReminderDao dao = AppDatabase.getInstance(getApplicationContext()).reminderDao();
            if (dao.findBySourceKey(Constants.SOURCE_TYPE_SMS, finalPkg, externalId) != null) {
                return;
            }
            // Merge/skip duplicates matching an existing active reminder on the same day.
            List<ReminderItem> active = dao.getActiveRemindersSync();
            ZoneId zone = ZoneId.systemDefault();
            for (ReminderItem existing : active) {
                if (SourcePrivacyHelper.isLikelyDuplicate(
                        existing.title,
                        existing.deadlineMillis,
                        finalTitle,
                        extracted.deadlineMillis,
                        zone
                )) {
                    return;
                }
            }

            ReminderItem item = new ReminderItem();
            item.sourceType = Constants.SOURCE_TYPE_SMS;
            item.sourceId = finalPkg;
            item.externalId = externalId;
            item.title = finalTitle;
            item.taskCategory = category;
            item.sender = finalAppLabel;
            item.subject = "";
            item.sourceSentence = finalSentence;
            item.deadlineMillis = extracted.deadlineMillis;
            item.customRemindAtMillis = 0L;
            item.morningReminderEnabled = true;
            item.followupCheckEnabled = true;
            item.priority = scored.priority;
            item.score = scored.score;
            item.status = ReminderItem.Status.ACTIVE;
            item.isUnsure = extracted.isUnsure;
            item.createdAt = now;

            long insertedId = dao.insertReminder(item);
            if (insertedId > 0L) {
                item.id = insertedId;
                ReminderScheduler.scheduleForReminder(getApplicationContext(), item);
            }
        });
    }

    @Override
    public void onDestroy() {
        executor.shutdownNow();
        super.onDestroy();
    }

    @NonNull
    private String resolveAppLabel(@NonNull String pkg) {
        try {
            PackageManager pm = getPackageManager();
            CharSequence label = pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0));
            return label != null && label.length() > 0 ? label.toString() : pkg;
        } catch (PackageManager.NameNotFoundException ignored) {
            return pkg;
        }
    }

    @NonNull
    private static String buildExternalKey(@NonNull String pkg, @NonNull String title, long deadlineMillis) {
        long dayBucket = deadlineMillis / (24L * 60L * 60L * 1000L);
        String raw = pkg + "|" + title.toLowerCase(java.util.Locale.ROOT) + "|" + dayBucket;
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] hash = md.digest(raw.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(16);
            for (int i = 0; i < 8; i++) {
                sb.append(String.format(java.util.Locale.ROOT, "%02x", hash[i]));
            }
            return "notif-" + sb;
        } catch (Exception ignored) {
            return "notif-" + Math.abs(raw.hashCode());
        }
    }

    @NonNull
    private static String safeString(CharSequence cs) {
        return cs == null ? "" : cs.toString().trim();
    }
}
