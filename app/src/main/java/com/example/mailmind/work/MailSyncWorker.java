package com.example.mailmind.work;

import android.accounts.Account;
import android.content.Context;
import android.content.SharedPreferences;

import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import com.example.mailmind.analysis.Analyzer;
import com.example.mailmind.analysis.PriorityScorer;
import com.example.mailmind.auth.GoogleAuthManager;
import com.example.mailmind.data.db.AppDatabase;
import com.example.mailmind.data.db.ReminderDao;
import com.example.mailmind.data.db.ReminderItem;
import com.example.mailmind.data.gmail.GmailClient;
import com.example.mailmind.data.repo.MailRepository;
import com.example.mailmind.notify.NotificationDedupStore;
import com.example.mailmind.notify.NotificationHelper;
import com.example.mailmind.source.SmsInboxScanner;
import com.example.mailmind.update.AppUpdateChecker;
import com.example.mailmind.source.GmailSource;
import com.example.mailmind.source.RawMessage;
import com.example.mailmind.util.Constants;
import com.example.mailmind.util.DateUtils;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.Scope;
import com.google.android.gms.tasks.Tasks;

import java.util.Collections;
import java.util.List;
import java.util.concurrent.TimeUnit;

/**
 * Periodic background worker that incrementally syncs ONLY newly arrived emails
 * via Gmail's History API even while the app is closed or the phone screen is off.
 * Silently skips if user authorization requires interactive resolution (no popups).
 */
public class MailSyncWorker extends Worker {

    private static final String UNIQUE_WORK_NAME = "mailmind_periodic_gmail_sync";
    private static final long REPEAT_INTERVAL_MINUTES = 15L;

    public MailSyncWorker(@NonNull Context context, @NonNull WorkerParameters workerParams) {
        super(context, workerParams);
    }

    public static void enqueuePeriodic(@NonNull Context context) {
        // No hard network constraint so offline on-device SMS inbox catch-up runs even without internet.
        // Gmail sync and update checks check connectivity individually inside doWork().
        Constraints constraints = new Constraints.Builder()
                .build();
        PeriodicWorkRequest request = new PeriodicWorkRequest.Builder(
                MailSyncWorker.class,
                REPEAT_INTERVAL_MINUTES,
                TimeUnit.MINUTES
        )
                .setConstraints(constraints)
                .build();
        WorkManager.getInstance(context.getApplicationContext()).enqueueUniquePeriodicWork(
                UNIQUE_WORK_NAME,
                ExistingPeriodicWorkPolicy.UPDATE,
                request
        );
    }

    @NonNull
    @Override
    public Result doWork() {
        Context appContext = getApplicationContext();

        // 1. Offline-capable on-device SMS inbox catch-up (enabled in `full` builds only).
        if (com.example.mailmind.BuildConfig.SMS_FEATURES_ENABLED && SmsInboxScanner.hasPermission(appContext)) {
            SmsInboxScanner.scanLast30Days(appContext, true);
        }

        if (!MailRepository.isNetworkAvailable(appContext)) {
            return Result.success();
        }
        // 2. Check for a newer APK release quietly in the background (posts deduplicated notification once per version).
        AppUpdateChecker.checkForUpdateSync(appContext);
        GoogleAuthManager authManager = new GoogleAuthManager();
        if (!authManager.isSignedIn(appContext)) {
            return Result.success();
        }
        String accountEmail = authManager.getSignedInEmail(appContext);
        if (accountEmail.isEmpty()) {
            return Result.success();
        }

        // Silent background token check (zero UI).
        String accessToken;
        try {
            AuthorizationRequest authReq = AuthorizationRequest.builder()
                    .setRequestedScopes(Collections.singletonList(new Scope(Constants.GMAIL_READONLY_SCOPE)))
                    .setAccount(new Account(accountEmail, Constants.GOOGLE_ACCOUNT_TYPE))
                    .build();
            AuthorizationResult authResult = Tasks.await(
                    Identity.getAuthorizationClient(appContext).authorize(authReq),
                    15L,
                    TimeUnit.SECONDS
            );
            if (authResult == null || authResult.hasResolution()
                    || authResult.getAccessToken() == null
                    || authResult.getAccessToken().isEmpty()) {
                return Result.success();
            }
            accessToken = authResult.getAccessToken();
        } catch (Exception ignored) {
            return Result.retry();
        }

        SharedPreferences prefs = appContext.getSharedPreferences(Constants.PREFS_SESSION, Context.MODE_PRIVATE);
        long lastSyncMillis = prefs.getLong(Constants.KEY_LAST_SYNC_MILLIS, 0L);
        String lastHistoryId = prefs.getString(Constants.KEY_LAST_HISTORY_ID, null);

        try {
            GmailClient client = new GmailClient();
            // Bound fallback scan count in background so battery & data stay minimal.
            GmailSource source = new GmailSource(
                    client,
                    accountEmail,
                    () -> accessToken,
                    "newer_than:7d -in:trash -in:spam",
                    50,
                    true
            );
            GmailSource.FetchResult fetchResult = source.fetchIncremental(lastSyncMillis, lastHistoryId);
            List<RawMessage> messages = fetchResult.messages;
            long now = System.currentTimeMillis();
            Analyzer analyzer = new Analyzer();
            ReminderDao dao = AppDatabase.getInstance(appContext).reminderDao();

            for (RawMessage raw : messages) {
                ReminderItem analyzed = analyzer.analyzeEmail(raw, now, 0);
                if (analyzed == null) {
                    continue;
                }
                ReminderItem existing = dao.findBySourceKey(
                        analyzed.sourceType,
                        analyzed.sourceId,
                        analyzed.externalId
                );
                if (existing == null) {
                    long insertedId = dao.insertReminder(analyzed);
                    if (insertedId > 0L) {
                        analyzed.id = insertedId;
                        ReminderScheduler.scheduleForReminder(appContext, analyzed);
                        if (!analyzed.isUnsure
                                && (analyzed.priority == PriorityScorer.Priority.HIGH
                                || analyzed.deadlineMillis - now <= Constants.OFFSET_ONE_DAY_MS)
                                && NotificationDedupStore.markAndCheckFirst(
                                appContext, analyzed.id, Constants.ALERT_KIND_NEW_DEADLINE, analyzed.deadlineMillis)) {
                            String dueLabel = DateUtils.formatDeadline(analyzed.deadlineMillis, now);
                            NotificationHelper.showWhatsAppStyleNotification(
                                    appContext,
                                    analyzed,
                                    Constants.ALERT_KIND_NEW_DEADLINE,
                                    "New deadline · " + dueLabel
                            );
                        }
                    }
                } else if (existing.sourceDeleted != analyzed.sourceDeleted) {
                    dao.updateSourceDeleted(existing.id, analyzed.sourceDeleted);
                }
            }

            SharedPreferences.Editor editor = prefs.edit().putLong(Constants.KEY_LAST_SYNC_MILLIS, now);
            if (fetchResult.nextHistoryId != null && !fetchResult.nextHistoryId.trim().isEmpty()) {
                editor.putString(Constants.KEY_LAST_HISTORY_ID, fetchResult.nextHistoryId.trim());
            }
            editor.apply();
            return Result.success();
        } catch (Exception ignored) {
            return Result.retry();
        }
    }
}
