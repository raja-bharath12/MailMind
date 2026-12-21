package com.example.mailmind.util;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.example.mailmind.data.db.ReminderItem;

import java.util.regex.Pattern;

public final class GmailLinkHelper {

    private static final Pattern SAFE_GMAIL_ID = Pattern.compile("^[a-zA-Z0-9_-]{6,64}$");
    private static final String GMAIL_PACKAGE = "com.google.android.gm";

    private GmailLinkHelper() {
    }

    public static boolean canOpenInMail(@Nullable ReminderItem item) {
        if (item == null || !Constants.SOURCE_TYPE_EMAIL.equals(item.sourceType)) {
            return false;
        }
        return item.externalId != null && SAFE_GMAIL_ID.matcher(item.externalId.trim()).matches();
    }

    @Nullable
    public static String buildGmailUrl(@Nullable ReminderItem item) {
        if (!canOpenInMail(item)) {
            return null;
        }
        String email = item.sourceId == null ? "" : item.sourceId.trim();
        String authParam = (!email.isEmpty() && email.contains("@"))
                ? "?authuser=" + Uri.encode(email)
                : "";
        return "https://mail.google.com/mail/" + authParam + "#all/" + Uri.encode(item.externalId.trim());
    }

    public static boolean openInGmail(@NonNull Context context, @Nullable ReminderItem item) {
        String url = buildGmailUrl(item);
        if (url == null) {
            return false;
        }
        Uri uri = Uri.parse(url);
        Intent gmailIntent = new Intent(Intent.ACTION_VIEW, uri)
                .addCategory(Intent.CATEGORY_BROWSABLE)
                .setPackage(GMAIL_PACKAGE);
        try {
            context.startActivity(gmailIntent);
            return true;
        } catch (ActivityNotFoundException ignored) {
            Intent browserIntent = new Intent(Intent.ACTION_VIEW, uri)
                    .addCategory(Intent.CATEGORY_BROWSABLE);
            try {
                context.startActivity(browserIntent);
                return true;
            } catch (ActivityNotFoundException ignoredAgain) {
                return false;
            }
        }
    }
}
