package com.example.mailmind.util;

public final class Constants {

    private Constants() {
    }

    public static final String SOURCE_TYPE_EMAIL = "EMAIL";
    public static final String SOURCE_TYPE_SMS = "SMS";
    public static final String SOURCE_TYPE_MANUAL = "MANUAL";

    public static final String GOOGLE_ACCOUNT_TYPE = "com.google";
    public static final String GMAIL_BASE_URL = "https://gmail.googleapis.com/";
    public static final String GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

    public static final int GMAIL_PAGE_SIZE = 100;
    public static final int GMAIL_LATEST_COUNT = 500;
    public static final String GMAIL_LATEST_QUERY = "-in:trash -in:spam";
    public static final String GMAIL_INITIAL_SYNC_QUERY = "-in:trash -in:spam";

    public static final String PREFS_SESSION = "mailmind_session";
    public static final String KEY_SIGNED_IN = "signed_in";
    public static final String KEY_ACCOUNT_EMAIL = "account_email";
    public static final String KEY_ACCOUNT_DISPLAY_NAME = "account_display_name";
    public static final String KEY_LAST_SYNC_MILLIS = "last_sync_millis";
    public static final String KEY_LAST_HISTORY_ID = "last_history_id";

    // On-device sources & opt-in cloud sync preferences
    public static final String PREFS_SOURCES = "mailmind_sources";
    public static final String KEY_SELECTED_APPS = "selected_notification_apps";
    public static final String KEY_CLOUD_SYNC_CONSENT = "cloud_sync_consent";

    // Share-to-MailMind prefill extras for EditReminderActivity
    public static final String EXTRA_PREFILL_TITLE = "extra_prefill_title";
    public static final String EXTRA_PREFILL_SENDER = "extra_prefill_sender";
    public static final String EXTRA_PREFILL_NOTE = "extra_prefill_note";
    public static final String EXTRA_PREFILL_CATEGORY = "extra_prefill_category";
    public static final String EXTRA_PREFILL_DEADLINE = "extra_prefill_deadline";

    public static final int MAX_HTTP_RETRIES = 3;
    public static final long INITIAL_BACKOFF_MS = 500L;
    public static final long MAX_BACKOFF_MS = 8000L;
    public static final int HTTP_TIMEOUT_SECONDS = 20;

    // Notification channels (v2 forces sound/vibration/heads-up defaults cleanly)
    public static final String CHANNEL_HIGH_ID = "mailmind_reminders_high_v2";
    public static final String CHANNEL_NORMAL_ID = "mailmind_reminders_normal";
    public static final String CHANNEL_DIGEST_ID = "mailmind_daily_digest";

    // Smart reminder timings
    public static final int MORNING_HOUR = 6;
    public static final int MORNING_MINUTE = 30;
    public static final long OFFSET_ONE_DAY_MS = 24L * 60L * 60L * 1000L;
    public static final long OFFSET_TWO_HOURS_MS = 2L * 60L * 60L * 1000L;
    public static final long FOLLOWUP_AFTER_DEADLINE_MS = 15L * 60L * 1000L;
    public static final long SNOOZE_ONE_HOUR_MS = 60L * 60L * 1000L;

    // Alert kinds
    public static final String ALERT_KIND_MORNING = "MORNING";
    public static final String ALERT_KIND_DUE = "DUE";
    public static final String ALERT_KIND_ONE_DAY = "ONE_DAY";
    public static final String ALERT_KIND_TWO_HOURS = "TWO_HOURS";
    public static final String ALERT_KIND_AT_DEADLINE = "AT_DEADLINE";
    public static final String ALERT_KIND_SNOOZE = "SNOOZE";
    public static final String ALERT_KIND_NEW_DEADLINE = "NEW_DEADLINE";
    public static final String ALERT_KIND_FOLLOWUP = "FOLLOWUP";

    // Alarm & notification actions / extras
    public static final String ACTION_REMINDER_TRIGGER = "com.example.mailmind.action.REMINDER_TRIGGER";
    public static final String ACTION_MARK_DONE = "com.example.mailmind.action.MARK_DONE";
    public static final String ACTION_SNOOZE_1H = "com.example.mailmind.action.SNOOZE_1H";
    public static final String ACTION_REMOVE_REMINDER = "com.example.mailmind.action.REMOVE_REMINDER";

    public static final String EXTRA_REMINDER_ID = "extra_reminder_id";
    public static final String EXTRA_OFFSET_LABEL = "extra_offset_label";
    public static final String EXTRA_ALERT_KIND = "extra_alert_kind";
    public static final String EXTRA_SCHEDULED_FOR = "extra_scheduled_for";
    public static final String EXTRA_OPEN_NOTIFICATIONS = "extra_open_notifications";
    public static final String EXTRA_NOTIFICATION_ID = "extra_notification_id";
}
