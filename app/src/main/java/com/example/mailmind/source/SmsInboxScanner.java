package com.example.mailmind.source;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.provider.Telephony;

import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;

import com.example.mailmind.analysis.DateExtractor;
import com.example.mailmind.analysis.KeywordRules;
import com.example.mailmind.analysis.PriorityScorer;
import com.example.mailmind.analysis.SourcePrivacyHelper;
import com.example.mailmind.analysis.TaskTypeClassifier;
import com.example.mailmind.data.db.AppDatabase;
import com.example.mailmind.data.db.ReminderDao;
import com.example.mailmind.data.db.ReminderItem;
import com.example.mailmind.notify.NotificationDedupStore;
import com.example.mailmind.notify.NotificationHelper;
import com.example.mailmind.util.Constants;
import com.example.mailmind.util.DateUtils;
import com.example.mailmind.work.ReminderScheduler;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.ZoneId;
import java.util.List;
import java.util.Locale;

/**
 * 100% on-device scanner for recent SMS inbox messages (last 30 days).
 * Reads `content://sms/inbox` only after explicit user tap + READ_SMS permission.
 * Drops OTPs immediately in RAM, redacts sensitive numbers, deduplicates against Room,
 * stores only extracted deadline lines locally, and NEVER sends SMS data to any backend.
 */
public final class SmsInboxScanner {

    private static final long THIRTY_DAYS_MS = 30L * 24L * 60L * 60L * 1000L;
    private static final int MAX_MESSAGES = 300;
    private static final int MAX_TITLE_LEN = 80;

    public static final class ScanResult {
        public final int scanned;
        public final int added;
        public final int skippedOtp;
        public final int skippedDuplicate;

        public ScanResult(int scanned, int added, int skippedOtp, int skippedDuplicate) {
            this.scanned = scanned;
            this.added = added;
            this.skippedOtp = skippedOtp;
            this.skippedDuplicate = skippedDuplicate;
        }
    }

    private SmsInboxScanner() {
    }

    public static boolean hasPermission(@NonNull Context context) {
        return ContextCompat.checkSelfPermission(context, Manifest.permission.READ_SMS)
                == PackageManager.PERMISSION_GRANTED;
    }

    /**
     * Processes a single SMS message completely on-device (used by both SmsReceiver
     * for instant closed-app detection and SmsInboxScanner for 30-day catch-up).
     * Returns true if a new reminder was saved locally.
     */
    public static boolean processSingleSms(
            @NonNull Context appContext,
            @NonNull String rawAddress,
            @NonNull String rawBody,
            long receivedAt,
            boolean notifyIfNew
    ) {
        if (rawBody.trim().isEmpty()) {
            return false;
        }
        String boundedBody = rawBody.length() > 4000 ? rawBody.substring(0, 4000) : rawBody;
        if (SourcePrivacyHelper.isOtpOnlyMessage(boundedBody)) {
            return false;
        }
        int keywordScore = KeywordRules.score(rawAddress, boundedBody);
        if (keywordScore == KeywordRules.SCORE_NONE) {
            return false;
        }
        DateExtractor dateExtractor = new DateExtractor();
        DateExtractor.ExtractedDate extracted = dateExtractor.extract("", boundedBody, receivedAt);
        if (extracted == null) {
            return false;
        }

        ReminderDao dao = AppDatabase.getInstance(appContext).reminderDao();
        String safeSender = formatSenderLabel(rawAddress);
        String redactedSentence = SourcePrivacyHelper.redactSensitive(extracted.sourceSentence);
        String title = buildCandidateTitle(safeSender, redactedSentence);
        String category = TaskTypeClassifier.classify(title, redactedSentence);
        String externalId = buildExternalKey(safeSender, title, extracted.deadlineMillis);

        if (dao.findBySourceKey(Constants.SOURCE_TYPE_SMS, "sms-inbox", externalId) != null) {
            return false;
        }

        ZoneId zone = ZoneId.systemDefault();
        for (ReminderItem existing : dao.getActiveRemindersSync()) {
            if (SourcePrivacyHelper.isLikelyDuplicate(
                    existing.title,
                    existing.deadlineMillis,
                    title,
                    extracted.deadlineMillis,
                    zone
            )) {
                return false;
            }
        }

        long now = System.currentTimeMillis();
        PriorityScorer.ScoreResult scored = PriorityScorer.score(extracted.deadlineMillis, now, 10, keywordScore, 0);
        ReminderItem item = new ReminderItem();
        item.sourceType = Constants.SOURCE_TYPE_SMS;
        item.sourceId = "sms-inbox";
        item.externalId = externalId;
        item.title = title;
        item.taskCategory = category;
        item.sender = safeSender;
        item.subject = "";
        item.sourceSentence = redactedSentence;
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
        if (insertedId <= 0L) {
            return false;
        }
        item.id = insertedId;
        ReminderScheduler.scheduleForReminder(appContext, item);
        if (notifyIfNew
                && !item.isUnsure
                && (item.priority == PriorityScorer.Priority.HIGH
                || item.deadlineMillis - now <= Constants.OFFSET_ONE_DAY_MS)
                && NotificationDedupStore.markAndCheckFirst(
                appContext, item.id, Constants.ALERT_KIND_DUE, item.deadlineMillis)) {
            String dueLabel = DateUtils.formatDeadline(item.deadlineMillis, now);
            NotificationHelper.showWhatsAppStyleNotification(
                    appContext,
                    item,
                    Constants.ALERT_KIND_DUE,
                    "New SMS deadline · " + dueLabel
            );
        }
        return true;
    }

    @NonNull
    public static ScanResult scanLast30Days(@NonNull Context context) {
        return scanLast30Days(context, false);
    }

    @NonNull
    public static ScanResult scanLast30Days(@NonNull Context context, boolean notifyNewUrgent) {
        if (!hasPermission(context)) {
            return new ScanResult(0, 0, 0, 0);
        }

        Context appContext = context.getApplicationContext();
        long now = System.currentTimeMillis();
        long cutoff = now - THIRTY_DAYS_MS;

        ReminderDao dao = AppDatabase.getInstance(appContext).reminderDao();
        List<ReminderItem> activeReminders = dao.getActiveRemindersSync();
        DateExtractor dateExtractor = new DateExtractor();
        ZoneId zone = ZoneId.systemDefault();

        int scanned = 0;
        int added = 0;
        int skippedOtp = 0;
        int skippedDuplicate = 0;

        String[] projection = new String[]{
                Telephony.Sms.Inbox._ID,
                Telephony.Sms.Inbox.ADDRESS,
                Telephony.Sms.Inbox.BODY,
                Telephony.Sms.Inbox.DATE
        };
        String selection = Telephony.Sms.Inbox.DATE + " >= ?";
        String[] selectionArgs = new String[]{String.valueOf(cutoff)};
        String sortOrder = Telephony.Sms.Inbox.DATE + " DESC";

        try (Cursor cursor = appContext.getContentResolver().query(
                Telephony.Sms.Inbox.CONTENT_URI,
                projection,
                selection,
                selectionArgs,
                sortOrder
        )) {
            if (cursor == null) {
                return new ScanResult(0, 0, 0, 0);
            }
            int addressIdx = cursor.getColumnIndex(Telephony.Sms.Inbox.ADDRESS);
            int bodyIdx = cursor.getColumnIndex(Telephony.Sms.Inbox.BODY);
            int dateIdx = cursor.getColumnIndex(Telephony.Sms.Inbox.DATE);

            while (cursor.moveToNext() && scanned < MAX_MESSAGES) {
                String rawAddress = addressIdx >= 0 ? safe(cursor.getString(addressIdx)) : "";
                String rawBody = bodyIdx >= 0 ? safe(cursor.getString(bodyIdx)) : "";
                long receivedAt = dateIdx >= 0 ? cursor.getLong(dateIdx) : now;
                scanned++;

                if (rawBody.isEmpty()) {
                    continue;
                }
                if (SourcePrivacyHelper.isOtpOnlyMessage(rawBody)) {
                    skippedOtp++;
                    continue;
                }

                int keywordScore = KeywordRules.score(rawAddress, rawBody);
                if (keywordScore == KeywordRules.SCORE_NONE) {
                    continue;
                }

                DateExtractor.ExtractedDate extracted = dateExtractor.extract("", rawBody, receivedAt);
                if (extracted == null) {
                    continue;
                }

                String safeSender = formatSenderLabel(rawAddress);
                String redactedSentence = SourcePrivacyHelper.redactSensitive(extracted.sourceSentence);
                String title = buildCandidateTitle(safeSender, redactedSentence);
                String category = TaskTypeClassifier.classify(title, redactedSentence);
                String externalId = buildExternalKey(safeSender, title, extracted.deadlineMillis);

                if (dao.findBySourceKey(Constants.SOURCE_TYPE_SMS, "sms-inbox", externalId) != null) {
                    skippedDuplicate++;
                    continue;
                }

                boolean dup = false;
                for (ReminderItem existing : activeReminders) {
                    if (SourcePrivacyHelper.isLikelyDuplicate(
                            existing.title,
                            existing.deadlineMillis,
                            title,
                            extracted.deadlineMillis,
                            zone
                    )) {
                        dup = true;
                        break;
                    }
                }
                if (dup) {
                    skippedDuplicate++;
                    continue;
                }

                PriorityScorer.ScoreResult scored = PriorityScorer.score(extracted.deadlineMillis, now, 10, keywordScore, 0);
                ReminderItem item = new ReminderItem();
                item.sourceType = Constants.SOURCE_TYPE_SMS;
                item.sourceId = "sms-inbox";
                item.externalId = externalId;
                item.title = title;
                item.taskCategory = category;
                item.sender = safeSender;
                item.subject = "";
                item.sourceSentence = redactedSentence;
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
                    activeReminders.add(item);
                    ReminderScheduler.scheduleForReminder(appContext, item);
                    if (notifyNewUrgent
                            && !item.isUnsure
                            && (item.priority == PriorityScorer.Priority.HIGH
                            || item.deadlineMillis - now <= Constants.OFFSET_ONE_DAY_MS)
                            && NotificationDedupStore.markAndCheckFirst(
                            appContext, item.id, Constants.ALERT_KIND_DUE, item.deadlineMillis)) {
                        String dueLabel = DateUtils.formatDeadline(item.deadlineMillis, now);
                        NotificationHelper.showWhatsAppStyleNotification(
                                appContext,
                                item,
                                Constants.ALERT_KIND_DUE,
                                "New SMS deadline · " + dueLabel
                        );
                    }
                    added++;
                }
            }
        } catch (SecurityException ignored) {
            return new ScanResult(scanned, added, skippedOtp, skippedDuplicate);
        }

        return new ScanResult(scanned, added, skippedOtp, skippedDuplicate);
    }

    /**
     * Masks raw numeric phone numbers while keeping short alphanumeric sender IDs (e.g. VK-TNEB).
     */
    @NonNull
    public static String formatSenderLabel(@NonNull String rawAddress) {
        String trimmed = rawAddress.trim();
        if (trimmed.isEmpty()) {
            return "SMS";
        }
        String digitsOnly = trimmed.replaceAll("[^0-9]", "");
        boolean hasLetters = trimmed.matches(".*[A-Za-z].*");
        if (!hasLetters && digitsOnly.length() >= 8) {
            return "SMS Sender";
        }
        return SourcePrivacyHelper.redactSensitive(trimmed);
    }

    @NonNull
    public static String buildCandidateTitle(@NonNull String safeSender, @NonNull String redactedSentence) {
        String cleaned = redactedSentence.trim();
        if (cleaned.isEmpty()) {
            return safeSender + " deadline";
        }
        if (cleaned.length() <= MAX_TITLE_LEN) {
            return cleaned;
        }
        return cleaned.substring(0, MAX_TITLE_LEN - 1).trim() + "…";
    }

    @NonNull
    private static String buildExternalKey(@NonNull String sender, @NonNull String title, long deadlineMillis) {
        long dayBucket = deadlineMillis / (24L * 60L * 60L * 1000L);
        String raw = sender.toLowerCase(Locale.ROOT) + "|" + title.toLowerCase(Locale.ROOT) + "|" + dayBucket;
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] hash = md.digest(raw.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(16);
            for (int i = 0; i < 8; i++) {
                sb.append(String.format(Locale.ROOT, "%02x", hash[i]));
            }
            return "sms-" + sb;
        } catch (Exception ignored) {
            return "sms-" + Math.abs(raw.hashCode());
        }
    }

    @NonNull
    private static String safe(String s) {
        return s == null ? "" : s.trim();
    }
}
