package com.example.mailmind.data.repo;

import android.app.PendingIntent;
import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.NonNull;
import androidx.lifecycle.LiveData;

import com.example.mailmind.analysis.Analyzer;
import com.example.mailmind.analysis.PriorityScorer;
import com.example.mailmind.analysis.TaskTypeClassifier;
import com.example.mailmind.auth.GoogleAuthManager;
import com.example.mailmind.data.db.AppDatabase;
import com.example.mailmind.data.db.NotificationEntry;
import com.example.mailmind.data.db.ReminderDao;
import com.example.mailmind.data.db.ReminderItem;
import com.example.mailmind.data.gmail.GmailClient;
import com.example.mailmind.notify.NotificationHelper;
import com.example.mailmind.source.GmailSource;
import com.example.mailmind.source.RawMessage;
import com.example.mailmind.source.SourceFetchException;
import com.example.mailmind.source.SourceFetchException.ErrorKind;
import com.example.mailmind.util.Constants;
import com.example.mailmind.work.ReminderScheduler;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MailRepository {

    public interface SyncCallback {
        void onSuccess(int emailsScanned, int remindersFound, long syncedAtMillis);

        void onResolutionRequired(@NonNull PendingIntent pendingIntent);

        void onError(@NonNull SourceFetchException error);
    }

    private final Context appContext;
    private final GoogleAuthManager authManager;
    private final GmailClient gmailClient;
    private final ReminderDao reminderDao;
    private final Analyzer analyzer;
    private final ExecutorService executor;
    private final Handler mainHandler;

    public MailRepository(
            @NonNull Context context,
            @NonNull GoogleAuthManager authManager,
            @NonNull GmailClient gmailClient
    ) {
        this.appContext = context.getApplicationContext();
        this.authManager = authManager;
        this.gmailClient = gmailClient;
        this.reminderDao = AppDatabase.getInstance(appContext).reminderDao();
        this.analyzer = new Analyzer();
        this.executor = Executors.newSingleThreadExecutor();
        this.mainHandler = new Handler(Looper.getMainLooper());
    }

    @NonNull
    public LiveData<List<ReminderItem>> observeActiveReminders() {
        return reminderDao.observeActiveReminders();
    }

    @NonNull
    public LiveData<List<ReminderItem>> observeWorkDoneItems() {
        return reminderDao.observeWorkDoneItems();
    }

    @NonNull
    public LiveData<ReminderItem> observeReminder(long id) {
        return reminderDao.observeById(id);
    }

    @NonNull
    public LiveData<List<NotificationEntry>> observeNotifications() {
        return reminderDao.observeNotifications();
    }

    @NonNull
    public LiveData<Integer> observeUnreadNotificationCount() {
        return reminderDao.observeUnreadNotificationCount();
    }

    public void authorizeAndSync(@NonNull String accountEmail, @NonNull SyncCallback callback) {
        if (!isNetworkAvailable(appContext)) {
            callback.onError(new SourceFetchException(ErrorKind.NETWORK, 0, "No internet connection"));
            return;
        }
        requestTokenAndSync(accountEmail, true, callback);
    }

    public void syncWithToken(
            @NonNull String accountEmail,
            @NonNull String accessToken,
            @NonNull SyncCallback callback
    ) {
        syncWithTokenInternal(accountEmail, accessToken, true, callback);
    }

    public void saveManualReminder(
            @NonNull String title,
            @NonNull String sender,
            @NonNull String note,
            @NonNull String taskCategory,
            long deadlineMillis,
            long remindAtMillis,
            boolean morningEnabled,
            boolean followupEnabled,
            @NonNull PriorityScorer.Priority priority,
            @NonNull Runnable onDone
    ) {
        executor.execute(() -> {
            long now = System.currentTimeMillis();
            ReminderItem item = new ReminderItem();
            item.sourceType = Constants.SOURCE_TYPE_MANUAL;
            item.sourceId = "manual";
            item.externalId = UUID.randomUUID().toString();
            item.title = title.trim();
            item.taskCategory = taskCategory.isEmpty()
                    ? TaskTypeClassifier.classify(title, note)
                    : taskCategory;
            item.sender = sender.trim().isEmpty() ? "Manual reminder" : sender.trim();
            item.subject = "";
            item.sourceSentence = note.trim();
            item.deadlineMillis = deadlineMillis;
            item.customRemindAtMillis = remindAtMillis;
            item.morningReminderEnabled = morningEnabled;
            item.followupCheckEnabled = followupEnabled;
            item.priority = priority;
            item.score = priority == PriorityScorer.Priority.HIGH
                    ? 90 : (priority == PriorityScorer.Priority.MEDIUM ? 60 : 30);
            item.status = ReminderItem.Status.ACTIVE;
            item.createdAt = now;

            long id = reminderDao.insertReminder(item);
            if (id > 0L) {
                item.id = id;
                ReminderScheduler.scheduleForReminder(appContext, item);
            }
            mainHandler.post(onDone);
        });
    }

    public void updateReminder(
            long id,
            @NonNull String title,
            @NonNull String taskCategory,
            long deadlineMillis,
            long remindAtMillis,
            boolean morningEnabled,
            boolean followupEnabled,
            @NonNull PriorityScorer.Priority priority,
            @NonNull Runnable onDone
    ) {
        executor.execute(() -> {
            ReminderItem existing = reminderDao.getByIdSync(id);
            if (existing != null) {
                existing.title = title.trim();
                existing.taskCategory = taskCategory;
                existing.deadlineMillis = deadlineMillis;
                existing.customRemindAtMillis = remindAtMillis;
                existing.morningReminderEnabled = morningEnabled;
                existing.followupCheckEnabled = followupEnabled;
                existing.priority = priority;
                existing.isUnsure = false;
                existing.score = priority == PriorityScorer.Priority.HIGH
                        ? Math.max(70, existing.score)
                        : (priority == PriorityScorer.Priority.MEDIUM ? 55 : 25);
                reminderDao.updateReminder(existing);
                ReminderScheduler.scheduleForReminder(appContext, existing);
            }
            mainHandler.post(onDone);
        });
    }

    public void setReminderStatus(long id, @NonNull ReminderItem.Status status) {
        executor.execute(() -> {
            long completedAt = status == ReminderItem.Status.DONE ? System.currentTimeMillis() : 0L;
            reminderDao.updateStatusWithTimestamp(id, status, completedAt);
            if (status == ReminderItem.Status.ACTIVE) {
                ReminderItem item = reminderDao.getByIdSync(id);
                if (item != null) {
                    ReminderScheduler.scheduleForReminder(appContext, item);
                }
            } else {
                ReminderScheduler.cancelForReminder(appContext, id);
                NotificationHelper.cancelAllForReminder(appContext, id);
                reminderDao.markNotificationsReadForReminder(id);
            }
        });
    }

    public void removeReminder(long id) {
        executor.execute(() -> {
            ReminderItem item = reminderDao.getByIdSync(id);
            ReminderScheduler.cancelForReminder(appContext, id);
            NotificationHelper.cancelAllForReminder(appContext, id);
            reminderDao.deleteNotificationsForReminder(id);
            if (item == null) {
                return;
            }
            // Keep DISMISSED tombstone for EMAIL/SMS items so re-sync never recreates them.
            if (Constants.SOURCE_TYPE_MANUAL.equals(item.sourceType)) {
                reminderDao.deleteById(id);
            } else {
                reminderDao.updateStatusWithTimestamp(id, ReminderItem.Status.DISMISSED, 0L);
            }
        });
    }

    public void snoozeOneHour(long id) {
        executor.execute(() -> {
            long snoozeAt = System.currentTimeMillis() + Constants.SNOOZE_ONE_HOUR_MS;
            reminderDao.updateCustomRemindAt(id, snoozeAt);
            reminderDao.updateStatusWithTimestamp(id, ReminderItem.Status.ACTIVE, 0L);
            reminderDao.markNotificationsReadForReminder(id);
            NotificationHelper.cancelAllForReminder(appContext, id);
            ReminderItem item = reminderDao.getByIdSync(id);
            if (item != null) {
                ReminderScheduler.scheduleForReminder(appContext, item);
            }
        });
    }

    public void markNotificationRead(long notificationId) {
        executor.execute(() -> reminderDao.markNotificationRead(notificationId));
    }

    public void markAllNotificationsRead() {
        executor.execute(reminderDao::markAllNotificationsRead);
    }

    public void clearReadNotifications() {
        executor.execute(reminderDao::clearReadNotifications);
    }

    public void setUserFeedback(long id, int feedback) {
        executor.execute(() -> reminderDao.updateFeedback(id, feedback));
    }

    public void saveLastSyncMillis(long syncedAtMillis) {
        appContext.getSharedPreferences(Constants.PREFS_SESSION, Context.MODE_PRIVATE)
                .edit()
                .putLong(Constants.KEY_LAST_SYNC_MILLIS, syncedAtMillis)
                .apply();
    }

    public long getLastSyncMillis() {
        return appContext.getSharedPreferences(Constants.PREFS_SESSION, Context.MODE_PRIVATE)
                .getLong(Constants.KEY_LAST_SYNC_MILLIS, 0L);
    }

    private String getLastHistoryId() {
        return appContext.getSharedPreferences(Constants.PREFS_SESSION, Context.MODE_PRIVATE)
                .getString(Constants.KEY_LAST_HISTORY_ID, null);
    }

    private void saveLastHistoryId(String historyId) {
        if (historyId == null || historyId.trim().isEmpty()) {
            return;
        }
        appContext.getSharedPreferences(Constants.PREFS_SESSION, Context.MODE_PRIVATE)
                .edit()
                .putString(Constants.KEY_LAST_HISTORY_ID, historyId.trim())
                .apply();
    }

    private void requestTokenAndSync(
            @NonNull String accountEmail,
            boolean allowRetryOnUnauthorized,
            @NonNull SyncCallback callback
    ) {
        authManager.authorizeGmailReadOnly(appContext, accountEmail, new GoogleAuthManager.AuthTokenCallback() {
            @Override
            public void onTokenReady(@NonNull String accessToken) {
                syncWithTokenInternal(accountEmail, accessToken, allowRetryOnUnauthorized, callback);
            }

            @Override
            public void onResolutionRequired(@NonNull PendingIntent pendingIntent) {
                callback.onResolutionRequired(pendingIntent);
            }

            @Override
            public void onFailure(@NonNull Exception error) {
                callback.onError(new SourceFetchException(
                        ErrorKind.UNAUTHORIZED,
                        401,
                        "Unable to authorize Gmail access",
                        error
                ));
            }
        });
    }

    private void syncWithTokenInternal(
            @NonNull String accountEmail,
            @NonNull String accessToken,
            boolean allowRetryOnUnauthorized,
            @NonNull SyncCallback callback
    ) {
        executor.execute(() -> {
            try {
                long lastSync = getLastSyncMillis();
                String lastHistoryId = getLastHistoryId();
                GmailSource source = new GmailSource(
                        gmailClient,
                        accountEmail,
                        () -> accessToken,
                        Constants.GMAIL_INITIAL_SYNC_QUERY,
                        Constants.GMAIL_LATEST_COUNT,
                        true
                );
                // Fast path: Gmail History API when historyId exists; else fallback to after:<lastSync> / full sync.
                GmailSource.FetchResult fetchResult = source.fetchIncremental(lastSync, lastHistoryId);
                List<RawMessage> messages = fetchResult.messages;
                long now = System.currentTimeMillis();
                int remindersFound = 0;

                for (RawMessage raw : messages) {
                    ReminderItem analyzed = analyzer.analyzeEmail(raw, now, 0);
                    if (analyzed == null) {
                        continue;
                    }
                    ReminderItem existing = reminderDao.findBySourceKey(
                            analyzed.sourceType,
                            analyzed.sourceId,
                            analyzed.externalId
                    );
                    if (existing == null) {
                        long insertedId = reminderDao.insertReminder(analyzed);
                        if (insertedId > 0L) {
                            analyzed.id = insertedId;
                            ReminderScheduler.scheduleForReminder(appContext, analyzed);
                            remindersFound++;
                        }
                    } else if (existing.sourceDeleted != analyzed.sourceDeleted) {
                        reminderDao.updateSourceDeleted(existing.id, analyzed.sourceDeleted);
                    }
                }

                // Persist historyId & lastSyncMillis only after all fetched messages finish cleanly.
                saveLastSyncMillis(now);
                saveLastHistoryId(fetchResult.nextHistoryId);
                int scannedCount = messages.size();
                int foundCount = remindersFound;
                mainHandler.post(() -> callback.onSuccess(scannedCount, foundCount, now));
            } catch (SourceFetchException e) {
                if (e.getErrorKind() == ErrorKind.UNAUTHORIZED && allowRetryOnUnauthorized) {
                    mainHandler.post(() -> authManager.clearInvalidToken(
                            appContext,
                            accessToken,
                            () -> requestTokenAndSync(accountEmail, false, callback)
                    ));
                    return;
                }
                mainHandler.post(() -> callback.onError(e));
            } catch (RuntimeException e) {
                SourceFetchException wrapped = new SourceFetchException(
                        ErrorKind.UNKNOWN,
                        0,
                        "Unexpected error while syncing mail",
                        e
                );
                mainHandler.post(() -> callback.onError(wrapped));
            }
        });
    }

    public void shutdown() {
        executor.shutdownNow();
    }

    public static boolean isNetworkAvailable(@NonNull Context context) {
        ConnectivityManager cm = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) {
            return false;
        }
        Network activeNetwork = cm.getActiveNetwork();
        if (activeNetwork == null) {
            return false;
        }
        NetworkCapabilities capabilities = cm.getNetworkCapabilities(activeNetwork);
        return capabilities != null && (
                capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                        || capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
                        || capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
                        || capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
        );
    }
}
