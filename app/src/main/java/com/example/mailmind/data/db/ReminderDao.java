package com.example.mailmind.data.db;

import androidx.lifecycle.LiveData;
import androidx.room.Dao;
import androidx.room.Insert;
import androidx.room.OnConflictStrategy;
import androidx.room.Query;
import androidx.room.Update;

import java.util.List;

@Dao
public interface ReminderDao {

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    long insertReminder(ReminderItem item);

    @Update
    void updateReminder(ReminderItem item);

    @Query("SELECT * FROM reminders WHERE sourceType = :sourceType AND sourceId = :sourceId AND externalId = :externalId LIMIT 1")
    ReminderItem findBySourceKey(String sourceType, String sourceId, String externalId);

    @Query("SELECT * FROM reminders WHERE id = :id LIMIT 1")
    ReminderItem getByIdSync(long id);

    @Query("SELECT * FROM reminders WHERE id = :id LIMIT 1")
    LiveData<ReminderItem> observeById(long id);

    @Query("SELECT * FROM reminders WHERE status = 'ACTIVE' ORDER BY score DESC, deadlineMillis ASC")
    LiveData<List<ReminderItem>> observeActiveReminders();

    @Query("SELECT * FROM reminders WHERE status != 'DISMISSED' ORDER BY deadlineMillis ASC")
    LiveData<List<ReminderItem>> observeWorkDoneItems();

    @Query("SELECT * FROM reminders WHERE status = 'ACTIVE'")
    List<ReminderItem> getActiveRemindersSync();

    @Query("UPDATE reminders SET status = :status, completedAtMillis = :completedAtMillis WHERE id = :id")
    void updateStatusWithTimestamp(long id, ReminderItem.Status status, long completedAtMillis);

    @Query("UPDATE reminders SET sourceDeleted = :deleted WHERE id = :id")
    void updateSourceDeleted(long id, boolean deleted);

    @Query("UPDATE reminders SET customRemindAtMillis = :remindAtMillis WHERE id = :id")
    void updateCustomRemindAt(long id, long remindAtMillis);

    @Query("UPDATE reminders SET userFeedback = :feedback WHERE id = :id")
    void updateFeedback(long id, int feedback);

    @Query("DELETE FROM reminders WHERE id = :id")
    void deleteById(long id);

    // Notifications tab entries (recorded whenever a reminder alarm triggers)
    @Insert
    long insertNotification(NotificationEntry entry);

    @Query("SELECT * FROM notifications ORDER BY firedAtMillis DESC")
    LiveData<List<NotificationEntry>> observeNotifications();

    @Query("SELECT COUNT(*) FROM notifications WHERE isRead = 0")
    LiveData<Integer> observeUnreadNotificationCount();

    @Query("UPDATE notifications SET isRead = 1 WHERE id = :id")
    void markNotificationRead(long id);

    @Query("UPDATE notifications SET isRead = 1 WHERE reminderId = :reminderId")
    void markNotificationsReadForReminder(long reminderId);

    @Query("DELETE FROM notifications WHERE reminderId = :reminderId")
    void deleteNotificationsForReminder(long reminderId);

    @Query("UPDATE notifications SET isRead = 1 WHERE isRead = 0")
    void markAllNotificationsRead();

    @Query("DELETE FROM notifications WHERE isRead = 1")
    void clearReadNotifications();
}
