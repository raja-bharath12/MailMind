package com.example.mailmind.ui.update;

import android.app.Activity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AlertDialog;

import com.example.mailmind.BuildConfig;
import com.example.mailmind.update.AppUpdateChecker;
import com.google.android.material.progressindicator.LinearProgressIndicator;

/**
 * Shared real-app update dialog with live download progress bar + SHA-256 verification status,
 * plus the post-upgrade "What's New" dialog shown automatically once after installing a new version.
 */
public final class UpdateDialogHelper {

    private UpdateDialogHelper() {
    }

    public static void showWhatsNewIfUpdated(@NonNull Activity activity) {
        if (activity.isFinishing() || activity.isDestroyed()) {
            return;
        }
        if (!AppUpdateChecker.checkIfAppWasUpdated(activity)) {
            return;
        }
        new AlertDialog.Builder(activity)
                .setTitle("MailMind updated to v" + BuildConfig.VERSION_NAME)
                .setMessage(
                        "• Automatic background sync for Gmail & SMS (even when closed)\n"
                                + "• On-device 30-day SMS scanner & instant incoming SMS receiver\n"
                                + "• Live in-app update dialog with download progress & verification"
                )
                .setPositiveButton("Got it", (d, w) -> AppUpdateChecker.markVersionSeen(activity))
                .setOnCancelListener(d -> AppUpdateChecker.markVersionSeen(activity))
                .show();
    }

    public static void showUpdateDialog(@NonNull Activity activity, @NonNull AppUpdateChecker.UpdateInfo info) {
        if (activity.isFinishing() || activity.isDestroyed()) {
            return;
        }

        int pad = (int) (20 * activity.getResources().getDisplayMetrics().density);
        LinearLayout container = new LinearLayout(activity);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setPadding(pad, pad / 2, pad, 0);

        TextView notesView = new TextView(activity);
        notesView.setTextSize(14f);
        notesView.setText(
                info.releaseNotes.isEmpty()
                        ? "MailMind v" + info.versionName + " is ready to download and install."
                        : info.releaseNotes
        );
        container.addView(notesView);

        LinearProgressIndicator progressBar = new LinearProgressIndicator(activity);
        LinearLayout.LayoutParams pbParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        );
        pbParams.topMargin = pad / 2;
        progressBar.setLayoutParams(pbParams);
        progressBar.setMax(100);
        progressBar.setVisibility(View.GONE);
        container.addView(progressBar);

        TextView statusView = new TextView(activity);
        statusView.setTextSize(12.5f);
        LinearLayout.LayoutParams stParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        );
        stParams.topMargin = pad / 4;
        statusView.setLayoutParams(stParams);
        statusView.setVisibility(View.GONE);
        container.addView(statusView);

        AlertDialog.Builder builder = new AlertDialog.Builder(activity)
                .setTitle("Update available (v" + info.versionName + ")")
                .setView(container)
                .setCancelable(!info.forceUpdate)
                .setPositiveButton("Update & Install", null);
        if (!info.forceUpdate) {
            builder.setNegativeButton("Later", null);
        }

        AlertDialog dialog = builder.show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(false);
            if (dialog.getButton(AlertDialog.BUTTON_NEGATIVE) != null) {
                dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(false);
            }
            progressBar.setVisibility(View.VISIBLE);
            progressBar.setIndeterminate(true);
            statusView.setVisibility(View.VISIBLE);
            statusView.setText("Starting download…");

            AppUpdateChecker.downloadAndInstall(
                    activity,
                    info,
                    new AppUpdateChecker.ProgressCallback() {
                        @Override
                        public void onProgress(int percent, long downloadedBytes, long totalBytes) {
                            progressBar.setIndeterminate(false);
                            progressBar.setProgress(percent, true);
                            statusView.setText(
                                    "Downloading " + AppUpdateChecker.formatBytes(downloadedBytes)
                                            + " / " + AppUpdateChecker.formatBytes(totalBytes)
                                            + " (" + percent + "%)"
                            );
                        }

                        @Override
                        public void onVerifying() {
                            progressBar.setIndeterminate(true);
                            statusView.setText("Verifying update checksum…");
                        }

                        @Override
                        public void onStatus(@NonNull String message) {
                            statusView.setText(message);
                        }

                        @Override
                        public void onError(@NonNull String message) {
                            progressBar.setVisibility(View.GONE);
                            statusView.setText(message);
                            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true);
                            if (dialog.getButton(AlertDialog.BUTTON_NEGATIVE) != null) {
                                dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(true);
                            }
                        }

                        @Override
                        public void onNeedsInstallPermission() {
                            progressBar.setVisibility(View.GONE);
                            statusView.setText("Allow installing updates in Settings, then tap Update & Install again.");
                            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true);
                            if (dialog.getButton(AlertDialog.BUTTON_NEGATIVE) != null) {
                                dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(true);
                            }
                        }

                        @Override
                        public void onReadyToInstall() {
                            statusView.setText("Opening Android installer…");
                            if (!info.forceUpdate) {
                                dialog.dismiss();
                            }
                        }
                    }
            );
        });
    }
}
