package com.example.mailmind.data.db;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.room.Database;
import androidx.room.Room;
import androidx.room.RoomDatabase;
import androidx.room.TypeConverters;
import androidx.room.migration.Migration;
import androidx.sqlite.db.SupportSQLiteDatabase;

@Database(
        entities = {ReminderItem.class, NotificationEntry.class},
        version = 2,
        exportSchema = false
)
@TypeConverters(Converters.class)
public abstract class AppDatabase extends RoomDatabase {

    private static volatile AppDatabase instance;

    static final Migration MIGRATION_1_2 = new Migration(1, 2) {
        @Override
        public void migrate(@NonNull SupportSQLiteDatabase db) {
            db.execSQL("ALTER TABLE reminders ADD COLUMN taskCategory TEXT NOT NULL DEFAULT 'IMPORTANT_WORK'");
            db.execSQL("ALTER TABLE reminders ADD COLUMN morningReminderEnabled INTEGER NOT NULL DEFAULT 1");
            db.execSQL("ALTER TABLE reminders ADD COLUMN followupCheckEnabled INTEGER NOT NULL DEFAULT 1");
            db.execSQL("ALTER TABLE reminders ADD COLUMN completedAtMillis INTEGER NOT NULL DEFAULT 0");
        }
    };

    public abstract ReminderDao reminderDao();

    @NonNull
    public static AppDatabase getInstance(@NonNull Context context) {
        if (instance == null) {
            synchronized (AppDatabase.class) {
                if (instance == null) {
                    instance = Room.databaseBuilder(
                            context.getApplicationContext(),
                            AppDatabase.class,
                            "mailmind.db"
                    )
                            .addMigrations(MIGRATION_1_2)
                            .build();
                }
            }
        }
        return instance;
    }
}
