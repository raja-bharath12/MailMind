package com.example.mailmind;

import android.app.Application;

import com.example.mailmind.notify.NotificationHelper;

public class MailMindApp extends Application {

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationHelper.createNotificationChannels(this);
    }
}
