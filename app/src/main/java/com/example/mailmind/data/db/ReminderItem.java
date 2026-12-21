package com.example.mailmind.data.db;

import androidx.annotation.NonNull;
import androidx.room.Entity;
import androidx.room.Index;
import androidx.room.PrimaryKey;

import com.example.mailmind.analysis.PriorityScorer.Priority;
import com.example.mailmind.analysis.TaskTypeClassifier;

@Entity(
        tableName = "reminders",
        indices = {
                @Index(value = {"sourceType", "sourceId", "externalId"}, unique = true)
        }
)
public class ReminderItem {

    public enum Status {
        ACTIVE,
        DONE,
        DISMISSED
    }

    @PrimaryKey(autoGenerate = true)
    public long id;

    @NonNull
    public String sourceType = "EMAIL";

    @NonNull
    public String sourceId = "";

    @NonNull
    public String externalId = "";

    @NonNull
    public String title = "";

    @NonNull
    public String taskCategory = TaskTypeClassifier.CAT_IMPORTANT_WORK;

    @NonNull
    public String sender = "";

    @NonNull
    public String subject = "";

    // Only the extracted sentence containing the date is stored — never full email/SMS bodies.
    @NonNull
    public String sourceSentence = "";

    public long deadlineMillis;

    // Optional explicit alarm trigger time (used for manual reminders and snooze).
    public long customRemindAtMillis;

    public boolean morningReminderEnabled = true;

    public boolean followupCheckEnabled = true;

    @NonNull
    public Priority priority = Priority.MEDIUM;

    public int score;

    @NonNull
    public Status status = Status.ACTIVE;

    public long completedAtMillis;

    public boolean isUnsure;

    public boolean sourceDeleted;

    public int userFeedback;

    @NonNull
    public String mergedSources = "[]";

    public long createdAt;
}
