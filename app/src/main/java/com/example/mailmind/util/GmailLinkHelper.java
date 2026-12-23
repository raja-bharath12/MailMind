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
    private static final Pattern EMAIL_IN_HEADER = Pattern.compile("[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\\.[a-zA-Z0-9-]+)+");

    private GmailLinkHelper() {
    }

    @Nullable
    public static String extractSenderEmail(@Nullable ReminderItem item) {
        if (item == null || item.sender == null) {
            return null;
        }
        java.util.regex.Matcher m = EMAIL_IN_HEADER.matcher(item.sender);
        if (m.find()) {
            return m.group().trim();
        }
        return null;
    }

    public static boolean canReply(@Nullable ReminderItem item) {
        return item != null && Constants.SOURCE_TYPE_EMAIL.equals(item.sourceType) && extractSenderEmail(item) != null;
    }

    public static boolean replyToMail(@NonNull Context context, @Nullable ReminderItem item) {
        String to = extractSenderEmail(item);
        if (to == null || item == null) {
            return false;
        }
        String rawSubject = (item.subject != null && !item.subject.trim().isEmpty())
                ? item.subject.trim()
                : (item.title == null ? "MailMind follow-up" : item.title.trim());
        String subject = rawSubject.toLowerCase(java.util.Locale.ROOT).startsWith("re:")
                ? rawSubject
                : "Re: " + rawSubject;
        Uri uri = Uri.parse("mailto:" + Uri.encode(to) + "?subject=" + Uri.encode(subject));
        Intent intent = new Intent(Intent.ACTION_SENDTO, uri);
        try {
            context.startActivity(intent);
            return true;
        } catch (ActivityNotFoundException ignored) {
            return false;
        }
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
                ? "?authuser=" + Uri.encode(email) + "&nocheckbrowser"
                : "?nocheckbrowser";
        return "https://mail.google.com/mail/" + authParam + "#all/" + Uri.encode(item.externalId.trim());
    }

    public static boolean openInGmail(@NonNull Context context, @Nullable ReminderItem item) {
        String url = buildGmailUrl(item);
        if (url == null) {
            return false;
        }
        // Open directly via browser/app-link handler because com.google.android.gm does not expose
        // a public native Intent for opening a specific threadId (forcing its package lands on Inbox).
        Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(url))
                .addCategory(Intent.CATEGORY_BROWSABLE);
        try {
            context.startActivity(browserIntent);
            return true;
        } catch (ActivityNotFoundException ignored) {
            return false;
        }
    }
}
