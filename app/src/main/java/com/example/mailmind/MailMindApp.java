package com.example.mailmind;

import android.app.Application;

import com.example.mailmind.notify.NotificationHelper;
import com.example.mailmind.work.MailSyncWorker;

public class MailMindApp extends Application {

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationHelper.createNotificationChannels(this);
        MailSyncWorker.enqueuePeriodic(this);
    }
}
