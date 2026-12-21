package com.example.mailmind.ui.home;

import android.app.Application;
import android.app.PendingIntent;
import android.content.Intent;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.StringRes;
import androidx.lifecycle.AndroidViewModel;
import androidx.lifecycle.LiveData;
import androidx.lifecycle.MutableLiveData;

import com.example.mailmind.R;
import com.example.mailmind.auth.GoogleAuthManager;
import com.example.mailmind.data.db.NotificationEntry;
import com.example.mailmind.data.db.ReminderItem;
import com.example.mailmind.data.gmail.GmailClient;
import com.example.mailmind.data.repo.MailRepository;
import com.example.mailmind.source.SourceFetchException;
import com.example.mailmind.source.SourceFetchException.ErrorKind;
import com.google.android.gms.common.api.ApiException;

import java.util.List;

public class HomeViewModel extends AndroidViewModel {

    private static final String TAG = "HomeViewModel";

    public static final class SyncState {
        public final boolean syncing;
        public final boolean authorizing;
        public final long syncedAtMillis;
        @StringRes
        public final int errorResId;
        public final boolean needsReconnect;

        SyncState(boolean syncing, boolean authorizing, long syncedAtMillis, @StringRes int errorResId, boolean needsReconnect) {
            this.syncing = syncing;
            this.authorizing = authorizing;
            this.syncedAtMillis = syncedAtMillis;
            this.errorResId = errorResId;
            this.needsReconnect = needsReconnect;
        }
    }

    public static final class Event<T> {
        private final T content;
        private boolean consumed;

        Event(@NonNull T content) {
            this.content = content;
        }

        @Nullable
        public T consume() {
            if (consumed) {
                return null;
            }
            consumed = true;
            return content;
        }
    }

    private final GoogleAuthManager authManager;
    private final MailRepository repository;
    private final MutableLiveData<SyncState> syncState;
    private final MutableLiveData<Event<PendingIntent>> authResolutionEvent = new MutableLiveData<>();
    private boolean hasSyncedOnce;

    public HomeViewModel(@NonNull Application application) {
        super(application);
        this.authManager = new GoogleAuthManager();
        this.repository = new MailRepository(application, authManager, new GmailClient());
        this.syncState = new MutableLiveData<>(
                new SyncState(false, false, repository.getLastSyncMillis(), 0, false)
        );
    }

    @NonNull
    public LiveData<List<ReminderItem>> observeActiveReminders() {
        return repository.observeActiveReminders();
    }

    @NonNull
    public LiveData<List<ReminderItem>> observeWorkDoneItems() {
        return repository.observeWorkDoneItems();
    }

    @NonNull
    public LiveData<List<NotificationEntry>> observeNotifications() {
        return repository.observeNotifications();
    }

    @NonNull
    public LiveData<Integer> observeUnreadNotificationCount() {
        return repository.observeUnreadNotificationCount();
    }

    @NonNull
    public LiveData<SyncState> getSyncState() {
        return syncState;
    }

    @NonNull
    public LiveData<Event<PendingIntent>> getAuthResolutionEvent() {
        return authResolutionEvent;
    }

    @NonNull
    public String getAccountEmail() {
        return authManager.getSignedInEmail(getApplication());
    }

    @NonNull
    public String getAccountDisplayName() {
        return authManager.getSignedInDisplayName(getApplication());
    }

    public boolean isSignedIn() {
        return authManager.isSignedIn(getApplication());
    }

    public void syncIfNeeded() {
        if (!hasSyncedOnce) {
            hasSyncedOnce = true;
            syncMail();
        }
    }

    public void syncMail() {
        String email = getAccountEmail();
        if (email.isEmpty()) {
            return;
        }
        SyncState current = currentSyncState();
        syncState.setValue(new SyncState(true, true, current.syncedAtMillis, 0, false));
        repository.authorizeAndSync(email, createSyncCallback());
    }

    public void onAuthorizationIntentResult(@Nullable Intent data) {
        String email = getAccountEmail();
        if (email.isEmpty()) {
            return;
        }
        try {
            String accessToken = authManager.extractTokenFromIntent(getApplication(), data);
            SyncState current = currentSyncState();
            syncState.setValue(new SyncState(true, false, current.syncedAtMillis, 0, false));
            repository.syncWithToken(email, accessToken, createSyncCallback());
        } catch (ApiException e) {
            Log.w(TAG, "Authorization intent failed with status " + e.getStatusCode());
            SyncState current = currentSyncState();
            syncState.setValue(new SyncState(false, false, current.syncedAtMillis, R.string.error_auth_expired, true));
        } catch (IllegalStateException e) {
            Log.w(TAG, "Authorization response missing access token");
            SyncState current = currentSyncState();
            syncState.setValue(new SyncState(false, false, current.syncedAtMillis, R.string.error_auth_expired, true));
        }
    }

    public void onAuthorizationCancelled() {
        SyncState current = currentSyncState();
        syncState.setValue(new SyncState(false, false, current.syncedAtMillis, R.string.error_auth_cancelled, true));
    }

    public void markDone(long reminderId) {
        repository.setReminderStatus(reminderId, ReminderItem.Status.DONE);
    }

    public void dismiss(long reminderId) {
        repository.setReminderStatus(reminderId, ReminderItem.Status.DISMISSED);
    }

    public void removeReminder(long reminderId) {
        repository.removeReminder(reminderId);
    }

    public void restoreActive(long reminderId) {
        repository.setReminderStatus(reminderId, ReminderItem.Status.ACTIVE);
    }

    public void snoozeOneHour(long reminderId) {
        repository.snoozeOneHour(reminderId);
    }

    public void markNotificationRead(long notificationId) {
        repository.markNotificationRead(notificationId);
    }

    public void markAllNotificationsRead() {
        repository.markAllNotificationsRead();
    }

    public void clearReadNotifications() {
        repository.clearReadNotifications();
    }

    public void signOut(@NonNull Runnable onComplete) {
        authManager.signOut(getApplication(), onComplete::run);
    }

    private MailRepository.SyncCallback createSyncCallback() {
        return new MailRepository.SyncCallback() {
            @Override
            public void onSuccess(int emailsScanned, int remindersFound, long syncedAtMillis) {
                syncState.setValue(new SyncState(false, false, syncedAtMillis, 0, false));
            }

            @Override
            public void onResolutionRequired(@NonNull PendingIntent pendingIntent) {
                SyncState current = currentSyncState();
                syncState.setValue(new SyncState(true, true, current.syncedAtMillis, 0, false));
                authResolutionEvent.setValue(new Event<>(pendingIntent));
            }

            @Override
            public void onError(@NonNull SourceFetchException error) {
                SyncState current = currentSyncState();
                boolean reconnect = error.getErrorKind() == ErrorKind.UNAUTHORIZED;
                syncState.setValue(new SyncState(
                        false,
                        false,
                        current.syncedAtMillis,
                        mapErrorRes(error.getErrorKind()),
                        reconnect
                ));
            }
        };
    }

    @NonNull
    private SyncState currentSyncState() {
        SyncState value = syncState.getValue();
        return value == null ? new SyncState(false, false, 0L, 0, false) : value;
    }

    @StringRes
    private static int mapErrorRes(@NonNull ErrorKind kind) {
        switch (kind) {
            case NETWORK:
                return R.string.error_offline;
            case UNAUTHORIZED:
                return R.string.error_auth_expired;
            case FORBIDDEN:
                return R.string.error_forbidden;
            case RATE_LIMITED:
                return R.string.error_rate_limited;
            case SERVER:
                return R.string.error_server;
            default:
                return R.string.error_unknown;
        }
    }

    @Override
    protected void onCleared() {
        super.onCleared();
        repository.shutdown();
    }
}
