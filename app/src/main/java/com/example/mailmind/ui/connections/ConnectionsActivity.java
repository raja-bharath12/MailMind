package com.example.mailmind.ui.connections;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.os.Bundle;
import android.provider.Settings;
import android.widget.CheckBox;

import androidx.activity.EdgeToEdge;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import com.example.mailmind.BuildConfig;
import com.example.mailmind.R;
import com.example.mailmind.databinding.ActivityConnectionsBinding;
import com.example.mailmind.source.SmsInboxScanner;
import com.example.mailmind.update.AppUpdateChecker;
import com.example.mailmind.util.Constants;
import com.google.android.material.snackbar.Snackbar;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Lets the user pick which installed apps (including SMS apps) MailMind's
 * NotificationListenerService may check on-device, open Notification Access settings,
 * and toggle explicit cloud sync consent for extracted tasks only.
 */
public class ConnectionsActivity extends AppCompatActivity {

    private ActivityConnectionsBinding binding;
    private SharedPreferences prefs;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final ActivityResultLauncher<String[]> smsPermissionLauncher =
            registerForActivityResult(
                    new ActivityResultContracts.RequestMultiplePermissions(),
                    results -> {
                        boolean readGranted = Boolean.TRUE.equals(results.get(Manifest.permission.READ_SMS));
                        if (readGranted) {
                            com.example.mailmind.work.MailSyncWorker.enqueuePeriodic(this);
                            runSmsInboxScan();
                        } else {
                            binding.smsScanStatusText.setText(
                                    "SMS permission denied. You can allow it in App Settings, or keep using Notification Access for new SMS."
                            );
                        }
                    }
            );

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        binding = ActivityConnectionsBinding.inflate(getLayoutInflater());
        setContentView(binding.getRoot());

        ViewCompat.setOnApplyWindowInsetsListener(binding.connectionsRoot, (view, windowInsets) -> {
            Insets insets = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        binding.toolbar.setNavigationOnClickListener(v -> finish());
        prefs = getSharedPreferences(Constants.PREFS_SOURCES, Context.MODE_PRIVATE);

        binding.appVersionText.setText("MailMind v" + BuildConfig.VERSION_NAME + " (build " + BuildConfig.VERSION_CODE + ")");
        binding.checkUpdateButton.setOnClickListener(v -> runManualUpdateCheck());

        binding.openNotifSettingsButton.setOnClickListener(v ->
                startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        );

        binding.scanSmsInboxButton.setOnClickListener(v -> {
            boolean hasReceive = checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED;
            if (SmsInboxScanner.hasPermission(this) && hasReceive) {
                runSmsInboxScan();
            } else {
                smsPermissionLauncher.launch(new String[]{Manifest.permission.READ_SMS, Manifest.permission.RECEIVE_SMS});
            }
        });

        binding.cloudSyncConsentCheckbox.setChecked(
                prefs.getBoolean(Constants.KEY_CLOUD_SYNC_CONSENT, false)
        );
        binding.cloudSyncConsentCheckbox.setOnCheckedChangeListener((btn, checked) ->
                prefs.edit().putBoolean(Constants.KEY_CLOUD_SYNC_CONSENT, checked).apply()
        );

        populateAppList();
    }

    @Override
    protected void onResume() {
        super.onResume();
        updateListenerStatus();
        updateSmsPermissionStatus();
    }

    private void updateSmsPermissionStatus() {
        boolean hasRead = SmsInboxScanner.hasPermission(this);
        boolean hasReceive = checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED;
        if (hasRead && hasReceive) {
            binding.smsScanStatusText.setText(
                    "SMS connected (no phone login needed): instant background detection + 15-min offline catch-up active. OTPs and full SMS stay off the server."
            );
            binding.scanSmsInboxButton.setText("Re-scan SMS inbox (last 30 days)");
        } else if (hasRead) {
            binding.smsScanStatusText.setText(
                    "SMS inbox scan allowed. Tap below to also allow instant closed-app SMS detection."
            );
            binding.scanSmsInboxButton.setText("Enable instant SMS sync & scan");
        } else {
            binding.smsScanStatusText.setText(
                    "Not connected yet. Tap below to allow SMS permission (no phone-number login needed — OTPs and full SMS stay on your phone)."
            );
            binding.scanSmsInboxButton.setText("Connect SMS & scan (last 30 days)");
        }
    }

    private void runSmsInboxScan() {
        binding.scanSmsInboxButton.setEnabled(false);
        binding.smsScanStatusText.setText("Scanning last 30 days of SMS on-device…");
        executor.execute(() -> {
            SmsInboxScanner.ScanResult res = SmsInboxScanner.scanLast30Days(getApplicationContext());
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) {
                    return;
                }
                binding.scanSmsInboxButton.setEnabled(true);
                binding.smsScanStatusText.setText(
                        "Scanned " + res.scanned + " SMS · " + res.added + " deadline"
                                + (res.added == 1 ? "" : "s") + " added · "
                                + res.skippedOtp + " OTP" + (res.skippedOtp == 1 ? "" : "s") + " ignored"
                                + (res.skippedDuplicate > 0 ? " · " + res.skippedDuplicate + " already tracked" : "")
                                + " (stored locally only)."
                );
            });
        });
    }

    @Override
    protected void onDestroy() {
        executor.shutdownNow();
        super.onDestroy();
    }

    private void runManualUpdateCheck() {
        binding.checkUpdateButton.setEnabled(false);
        binding.updateStatusText.setText("Checking for updates…");
        AppUpdateChecker.checkForUpdateManual(this, new AppUpdateChecker.ManualUpdateCallback() {
            @Override
            public void onUpdateAvailable(@NonNull AppUpdateChecker.UpdateInfo info) {
                binding.checkUpdateButton.setEnabled(true);
                binding.updateStatusText.setText("New version available: v" + info.versionName);
                String msg = info.releaseNotes.isEmpty()
                        ? "MailMind v" + info.versionName + " is ready to download and install."
                        : info.releaseNotes + "\n\nDownload and install MailMind v" + info.versionName + "?";
                AlertDialog.Builder builder = new AlertDialog.Builder(ConnectionsActivity.this)
                        .setTitle("Update available (v" + info.versionName + ")")
                        .setMessage(msg)
                        .setCancelable(!info.forceUpdate)
                        .setPositiveButton("Update & Install", (d, w) ->
                                AppUpdateChecker.downloadAndInstall(
                                        ConnectionsActivity.this,
                                        info,
                                        new AppUpdateChecker.InstallCallback() {
                                            @Override
                                            public void onStatus(@NonNull String message) {
                                                binding.updateStatusText.setText(message);
                                            }

                                            @Override
                                            public void onError(@NonNull String message) {
                                                binding.updateStatusText.setText(message);
                                                Snackbar.make(binding.connectionsRoot, message, Snackbar.LENGTH_LONG).show();
                                            }

                                            @Override
                                            public void onNeedsInstallPermission() {
                                                binding.updateStatusText.setText("Allow installing updates, then tap Check for updates again.");
                                            }

                                            @Override
                                            public void onReadyToInstall() {
                                                binding.updateStatusText.setText("Opening Android installer…");
                                            }
                                        }
                                )
                        );
                if (!info.forceUpdate) {
                    builder.setNegativeButton("Later", null);
                }
                builder.show();
            }

            @Override
            public void onUpToDate(@NonNull String currentVersionName) {
                binding.checkUpdateButton.setEnabled(true);
                binding.updateStatusText.setText("You are on the latest version (v" + currentVersionName + ").");
            }

            @Override
            public void onError(@NonNull String message) {
                binding.checkUpdateButton.setEnabled(true);
                binding.updateStatusText.setText(message);
            }
        });
    }

    private void updateListenerStatus() {
        Set<String> enabled = NotificationManagerCompat.getEnabledListenerPackages(this);
        boolean active = enabled != null && enabled.contains(getPackageName());
        binding.notifStatusText.setText(
                active ? R.string.connections_status_enabled : R.string.connections_status_disabled
        );
    }

    private void populateAppList() {
        Set<String> saved = new HashSet<>(
                prefs.getStringSet(Constants.KEY_SELECTED_APPS, Collections.emptySet())
        );

        PackageManager pm = getPackageManager();
        Intent launcherIntent = new Intent(Intent.ACTION_MAIN);
        launcherIntent.addCategory(Intent.CATEGORY_LAUNCHER);
        List<ResolveInfo> resolved = pm.queryIntentActivities(launcherIntent, 0);

        Map<String, String> pkgToLabel = new LinkedHashMap<>();
        String selfPkg = getPackageName();
        for (ResolveInfo info : resolved) {
            if (info.activityInfo == null) continue;
            String pkg = info.activityInfo.packageName;
            if (pkg == null || pkg.equals(selfPkg) || pkgToLabel.containsKey(pkg)) continue;
            CharSequence label = info.loadLabel(pm);
            pkgToLabel.put(pkg, label == null ? pkg : label.toString());
        }

        List<Map.Entry<String, String>> entries = new ArrayList<>(pkgToLabel.entrySet());
        entries.sort(Comparator.comparing(e -> e.getValue().toLowerCase(java.util.Locale.ROOT)));

        binding.appCheckboxContainer.removeAllViews();
        for (Map.Entry<String, String> entry : entries) {
            String pkg = entry.getKey();
            CheckBox cb = new CheckBox(this);
            cb.setMinHeight((int) (48 * getResources().getDisplayMetrics().density));
            cb.setText(entry.getValue());
            cb.setChecked(saved.contains(pkg));
            cb.setOnCheckedChangeListener((buttonView, isChecked) -> {
                Set<String> updated = new HashSet<>(
                        prefs.getStringSet(Constants.KEY_SELECTED_APPS, Collections.emptySet())
                );
                if (isChecked) updated.add(pkg);
                else updated.remove(pkg);
                prefs.edit().putStringSet(Constants.KEY_SELECTED_APPS, updated).apply();
            });
            binding.appCheckboxContainer.addView(cb);
        }
    }
}
