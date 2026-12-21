package com.example.mailmind.data.db;

import androidx.annotation.NonNull;
import androidx.room.Entity;
import androidx.room.Index;
import androidx.room.PrimaryKey;

import com.example.mailmind.analysis.PriorityScorer.Priority;

@Entity(
        tableName = "notifications",
        indices = {@Index("reminderId"), @Index("firedAtMillis")}
)
public class NotificationEntry {

    @PrimaryKey(autoGenerate = true)
    public long id;

    public long reminderId;

    @NonNull
    public String title = "";

    @NonNull
    public String sender = "";

    @NonNull
    public String sourceType = "EMAIL";

    @NonNull
    public Priority priority = Priority.MEDIUM;

    @NonNull
    public String message = "";

    public long deadlineMillis;

    public long firedAtMillis;

    public boolean isRead;
}
