package com.example.mailmind.data.db;

import androidx.room.TypeConverter;

import com.example.mailmind.analysis.PriorityScorer.Priority;

public class Converters {

    @TypeConverter
    public static String fromPriority(Priority priority) {
        return priority == null ? Priority.MEDIUM.name() : priority.name();
    }

    @TypeConverter
    public static Priority toPriority(String value) {
        if (value == null) {
            return Priority.MEDIUM;
        }
        try {
            return Priority.valueOf(value);
        } catch (IllegalArgumentException ignored) {
            return Priority.MEDIUM;
        }
    }

    @TypeConverter
    public static String fromStatus(ReminderItem.Status status) {
        return status == null ? ReminderItem.Status.ACTIVE.name() : status.name();
    }

    @TypeConverter
    public static ReminderItem.Status toStatus(String value) {
        if (value == null) {
            return ReminderItem.Status.ACTIVE;
        }
        try {
            return ReminderItem.Status.valueOf(value);
        } catch (IllegalArgumentException ignored) {
            return ReminderItem.Status.ACTIVE;
        }
    }
}
