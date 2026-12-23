package com.example.mailmind.ui.home;

import android.Manifest;
import android.app.Activity;
import android.app.DatePickerDialog;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.view.MenuItem;
import android.view.View;
import android.widget.PopupMenu;

import androidx.activity.EdgeToEdge;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.GravityCompat;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.lifecycle.ViewModelProvider;
import androidx.recyclerview.widget.GridLayoutManager;
import androidx.recyclerview.widget.ItemTouchHelper;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import com.example.mailmind.R;
import com.example.mailmind.analysis.TaskTypeClassifier;
import com.example.mailmind.data.db.NotificationEntry;
import com.example.mailmind.data.db.ReminderItem;
import com.example.mailmind.databinding.ActivityHomeBinding;
import com.example.mailmind.ui.detail.DetailActivity;
import com.example.mailmind.ui.edit.EditReminderActivity;
import com.example.mailmind.ui.home.WorkDoneChartView.BarBucket;
import com.example.mailmind.ui.login.LoginActivity;
import com.example.mailmind.util.Constants;
import com.example.mailmind.util.DateUtils;
import com.example.mailmind.util.GmailLinkHelper;
import com.google.android.material.badge.BadgeDrawable;
import com.google.android.material.snackbar.Snackbar;
import com.google.android.material.tabs.TabLayout;

import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

public class HomeActivity extends AppCompatActivity {

    private static final int TAB_TODAY = 0;
    private static final int TAB_WEEK = 1;
    private static final int TAB_LATER = 2;
    private static final int TAB_OVERDUE = 3;
    private static final int TAB_NOTIFICATIONS = 4;

    private static final int RANGE_DAY = 0;
    private static final int RANGE_MONTH = 1;
    private static final int RANGE_YEAR = 2;

    private ActivityHomeBinding binding;
    private HomeViewModel viewModel;
    private ReminderAdapter reminderAdapter;
    private NotificationAdapter notificationAdapter;
    private WorkDoneTaskAdapter workDoneTaskAdapter;
    private ItemTouchHelper swipeHelper;

    private int activeTab = TAB_TODAY;
    private int chartRange = RANGE_DAY;
    private LocalDate selectedDate = LocalDate.now();
    private YearMonth selectedMonth = YearMonth.now();
    private int selectedYear = LocalDate.now().getYear();

    private List<ReminderItem> allActiveReminders = Collections.emptyList();
    private List<ReminderItem> allWorkDoneItems = Collections.emptyList();
    private List<NotificationEntry> allNotifications = Collections.emptyList();

    private final ActivityResultLauncher<IntentSenderRequest> authConsentLauncher =
            registerForActivityResult(
                    new ActivityResultContracts.StartIntentSenderForResult(),
                    result -> {
                        if (result.getResultCode() == Activity.RESULT_OK) {
                            viewModel.onAuthorizationIntentResult(result.getData());
                        } else {
                            viewModel.onAuthorizationCancelled();
                        }
                    }
            );

    private final ActivityResultLauncher<String> notifPermissionLauncher =
            registerForActivityResult(
                    new ActivityResultContracts.RequestPermission(),
                    granted -> { /* Notifications still show in the in-app Notifications tab. */ }
            );

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        binding = ActivityHomeBinding.inflate(getLayoutInflater());
        setContentView(binding.getRoot());

        ViewCompat.setOnApplyWindowInsetsListener(binding.drawerLayout, (view, windowInsets) -> {
            Insets insets = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            binding.homeRoot.setPadding(insets.left, insets.top, insets.right, insets.bottom);
            binding.workDoneDrawerPanel.setPadding(0, insets.top, insets.right, insets.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        viewModel = new ViewModelProvider(this).get(HomeViewModel.class);
        if (!viewModel.isSignedIn()) {
            navigateToLogin();
            return;
        }

        requestNotificationPermissionIfNeeded();
        setupHeader();
        setupTabs();
        setupRecyclerView();
        setupWorkDoneDrawer();
        observeViewModel();

        binding.refreshButton.setOnClickListener(v -> viewModel.syncMail());
        binding.errorActionButton.setOnClickListener(v -> viewModel.syncMail());
        binding.swipeRefreshLayout.setOnRefreshListener(() -> viewModel.syncMail());
        binding.addReminderFab.setOnClickListener(v -> startActivity(new Intent(this, EditReminderActivity.class)));
        binding.markAllReadButton.setOnClickListener(v -> viewModel.markAllNotificationsRead());
        binding.clearReadButton.setOnClickListener(v -> viewModel.clearReadNotifications());

        if (getIntent().getBooleanExtra(Constants.EXTRA_OPEN_NOTIFICATIONS, false)) {
            TabLayout.Tab notifTab = binding.tabLayout.getTabAt(TAB_NOTIFICATIONS);
            if (notifTab != null) {
                notifTab.select();
            }
        }

        viewModel.syncIfNeeded();
        com.example.mailmind.work.MailSyncWorker.enqueuePeriodic(this);
        checkForAppUpdate();
    }

    private void checkForAppUpdateManual() {
        Snackbar.make(binding.homeRoot, "Checking for updates…", Snackbar.LENGTH_SHORT).show();
        com.example.mailmind.update.AppUpdateChecker.checkForUpdateManual(
                this,
                new com.example.mailmind.update.AppUpdateChecker.ManualUpdateCallback() {
                    @Override
                    public void onUpdateAvailable(@NonNull com.example.mailmind.update.AppUpdateChecker.UpdateInfo info) {
                        showUpdateDialog(info);
                    }

                    @Override
                    public void onUpToDate(@NonNull String currentVersionName) {
                        if (!isFinishing() && !isDestroyed()) {
                            Snackbar.make(
                                    binding.homeRoot,
                                    "MailMind is up to date (v" + currentVersionName + ").",
                                    Snackbar.LENGTH_SHORT
                            ).show();
                        }
                    }

                    @Override
                    public void onError(@NonNull String message) {
                        if (!isFinishing() && !isDestroyed()) {
                            Snackbar.make(binding.homeRoot, message, Snackbar.LENGTH_LONG).show();
                        }
                    }
                }
        );
    }

    private void showUpdateDialog(@NonNull com.example.mailmind.update.AppUpdateChecker.UpdateInfo info) {
        if (isFinishing() || isDestroyed()) {
            return;
        }
        String message = info.releaseNotes.isEmpty()
                ? "MailMind " + info.versionName + " is available. Download and install now?"
                : info.releaseNotes + "\n\nDownload and install MailMind " + info.versionName + "?";
        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle("Update available (" + info.versionName + ")")
                .setMessage(message)
                .setCancelable(!info.forceUpdate)
                .setPositiveButton("Update & Install", (d, w) ->
                        com.example.mailmind.update.AppUpdateChecker.downloadAndInstall(
                                HomeActivity.this,
                                info,
                                new com.example.mailmind.update.AppUpdateChecker.InstallCallback() {
                                    @Override
                                    public void onStatus(@NonNull String msg) {
                                        Snackbar.make(binding.homeRoot, msg, Snackbar.LENGTH_SHORT).show();
                                    }

                                    @Override
                                    public void onError(@NonNull String msg) {
                                        Snackbar.make(binding.homeRoot, msg, Snackbar.LENGTH_LONG).show();
                                    }

                                    @Override
                                    public void onNeedsInstallPermission() {
                                        Snackbar.make(
                                                binding.homeRoot,
                                                "Allow MailMind to install updates, then tap Update again.",
                                                Snackbar.LENGTH_LONG
                                        ).show();
                                    }

                                    @Override
                                    public void onReadyToInstall() {
                                        Snackbar.make(binding.homeRoot, "Opening installer…", Snackbar.LENGTH_SHORT).show();
                                    }
                                }
                        )
                );
        if (!info.forceUpdate) {
            builder.setNegativeButton("Later", null);
        }
        builder.show();
    }

    private void checkForAppUpdate() {
        com.example.mailmind.update.AppUpdateChecker.checkForUpdateAsync(this, this::showUpdateDialog);
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS);
        }
    }

    private void setupHeader() {
        String email = viewModel.getAccountEmail();
        String displayName = viewModel.getAccountDisplayName();
        binding.accountInitialText.setText(extractInitial(displayName, email));
        binding.accountAvatarButton.setOnClickListener(this::showAccountMenu);
    }

    private void setupTabs() {
        binding.tabLayout.addTab(binding.tabLayout.newTab().setText(R.string.tab_today));
        binding.tabLayout.addTab(binding.tabLayout.newTab().setText(R.string.tab_week));
        binding.tabLayout.addTab(binding.tabLayout.newTab().setText(R.string.tab_later));
        binding.tabLayout.addTab(binding.tabLayout.newTab().setText(R.string.tab_overdue));
        binding.tabLayout.addTab(binding.tabLayout.newTab().setText(R.string.tab_notifications));

        binding.tabLayout.addOnTabSelectedListener(new TabLayout.OnTabSelectedListener() {
            @Override
            public void onTabSelected(TabLayout.Tab tab) {
                activeTab = tab.getPosition();
                updateAdapterForActiveTab();
                renderCurrentList();
            }

            @Override
            public void onTabUnselected(TabLayout.Tab tab) {
            }

            @Override
            public void onTabReselected(TabLayout.Tab tab) {
            }
        });
    }

    private void setupRecyclerView() {
        reminderAdapter = new ReminderAdapter(new ReminderAdapter.Listener() {
            @Override
            public void onItemClick(@NonNull ReminderItem item) {
                openDetail(item.id);
            }

            @Override
            public void onDoneClick(@NonNull ReminderItem item) {
                viewModel.markDone(item.id);
                showUndoSnackbar(item.id, R.string.snackbar_done);
            }

            @Override
            public void onSnoozeClick(@NonNull ReminderItem item) {
                viewModel.snoozeOneHour(item.id);
                Snackbar.make(binding.homeRoot, R.string.snackbar_snoozed, Snackbar.LENGTH_SHORT).show();
            }

            @Override
            public void onRemoveClick(@NonNull ReminderItem item) {
                confirmRemove(item.id);
            }

            @Override
            public void onGoToMailClick(@NonNull ReminderItem item) {
                if (!GmailLinkHelper.openInGmail(HomeActivity.this, item)) {
                    Snackbar.make(binding.homeRoot, R.string.error_open_mail, Snackbar.LENGTH_SHORT).show();
                }
            }
        });

        notificationAdapter = new NotificationAdapter(new NotificationAdapter.Listener() {
            @Override
            public void onNotificationClick(@NonNull NotificationEntry entry) {
                viewModel.markNotificationRead(entry.id);
                openDetail(entry.reminderId);
            }

            @Override
            public void onDoneClick(@NonNull NotificationEntry entry) {
                viewModel.markDone(entry.reminderId);
                showUndoSnackbar(entry.reminderId, R.string.snackbar_done);
            }

            @Override
            public void onSnoozeClick(@NonNull NotificationEntry entry) {
                viewModel.snoozeOneHour(entry.reminderId);
                Snackbar.make(binding.homeRoot, R.string.snackbar_snoozed, Snackbar.LENGTH_SHORT).show();
            }
        });

        int columns = getResources().getInteger(R.integer.reminder_grid_columns);
        binding.contentRecyclerView.setLayoutManager(
                columns > 1 ? new GridLayoutManager(this, columns) : new LinearLayoutManager(this)
        );

        swipeHelper = new ItemTouchHelper(new ItemTouchHelper.SimpleCallback(
                0,
                ItemTouchHelper.LEFT | ItemTouchHelper.RIGHT
        ) {
            @Override
            public boolean onMove(
                    @NonNull RecyclerView recyclerView,
                    @NonNull RecyclerView.ViewHolder viewHolder,
                    @NonNull RecyclerView.ViewHolder target
            ) {
                return false;
            }

            @Override
            public void onSwiped(@NonNull RecyclerView.ViewHolder viewHolder, int direction) {
                if (activeTab == TAB_NOTIFICATIONS) {
                    return;
                }
                int pos = viewHolder.getBindingAdapterPosition();
                if (pos < 0 || pos >= reminderAdapter.getItemCount()) {
                    return;
                }
                ReminderItem item = reminderAdapter.getItemAt(pos);
                if (direction == ItemTouchHelper.RIGHT) {
                    viewModel.markDone(item.id);
                    showUndoSnackbar(item.id, R.string.snackbar_done);
                } else {
                    viewModel.dismiss(item.id);
                    showUndoSnackbar(item.id, R.string.snackbar_dismissed);
                }
            }
        });
        updateAdapterForActiveTab();
    }

    private void setupWorkDoneDrawer() {
        workDoneTaskAdapter = new WorkDoneTaskAdapter(new WorkDoneTaskAdapter.Listener() {
            @Override
            public void onDoneClick(@NonNull ReminderItem item) {
                viewModel.markDone(item.id);
            }

            @Override
            public void onRemoveClick(@NonNull ReminderItem item) {
                confirmRemove(item.id);
            }
        });
        binding.workDoneRecyclerView.setLayoutManager(new LinearLayoutManager(this));
        binding.workDoneRecyclerView.setAdapter(workDoneTaskAdapter);

        binding.closeDrawerButton.setOnClickListener(v -> binding.drawerLayout.closeDrawer(GravityCompat.END));
        binding.rangeDayButton.setOnClickListener(v -> {
            chartRange = RANGE_DAY;
            renderWorkDoneDrawer();
        });
        binding.rangeMonthButton.setOnClickListener(v -> {
            chartRange = RANGE_MONTH;
            renderWorkDoneDrawer();
        });
        binding.rangeYearButton.setOnClickListener(v -> {
            chartRange = RANGE_YEAR;
            renderWorkDoneDrawer();
        });
        binding.prevPeriodButton.setOnClickListener(v -> shiftPeriod(-1));
        binding.nextPeriodButton.setOnClickListener(v -> shiftPeriod(1));
        binding.periodLabelButton.setOnClickListener(v -> {
            if (chartRange == RANGE_DAY) {
                new DatePickerDialog(
                        this,
                        (view, year, month, dayOfMonth) -> {
                            selectedDate = LocalDate.of(year, month + 1, dayOfMonth);
                            renderWorkDoneDrawer();
                        },
                        selectedDate.getYear(),
                        selectedDate.getMonthValue() - 1,
                        selectedDate.getDayOfMonth()
                ).show();
            } else {
                selectedMonth = YearMonth.now();
                selectedYear = LocalDate.now().getYear();
                renderWorkDoneDrawer();
            }
        });
    }

    private void shiftPeriod(int delta) {
        if (chartRange == RANGE_DAY) {
            selectedDate = selectedDate.plusDays(delta);
        } else if (chartRange == RANGE_MONTH) {
            selectedMonth = selectedMonth.plusMonths(delta);
        } else {
            selectedYear += delta;
        }
        renderWorkDoneDrawer();
    }

    private void renderWorkDoneDrawer() {
        long now = System.currentTimeMillis();
        ZoneId zone = ZoneId.systemDefault();
        List<ReminderItem> inRange = new ArrayList<>();

        for (ReminderItem item : allWorkDoneItems) {
            LocalDate dueDate = Instant.ofEpochMilli(item.deadlineMillis).atZone(zone).toLocalDate();
            if (chartRange == RANGE_DAY && dueDate.equals(selectedDate)) {
                inRange.add(item);
            } else if (chartRange == RANGE_MONTH && YearMonth.from(dueDate).equals(selectedMonth)) {
                inRange.add(item);
            } else if (chartRange == RANGE_YEAR && dueDate.getYear() == selectedYear) {
                inRange.add(item);
            }
        }

        if (chartRange == RANGE_DAY) {
            binding.periodLabelButton.setText(selectedDate.format(DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.getDefault())));
        } else if (chartRange == RANGE_MONTH) {
            binding.periodLabelButton.setText(selectedMonth.format(DateTimeFormatter.ofPattern("MMMM yyyy", Locale.getDefault())));
        } else {
            binding.periodLabelButton.setText(String.valueOf(selectedYear));
        }

        int total = inRange.size();
        int done = 0;
        for (ReminderItem item : inRange) {
            if (item.status == ReminderItem.Status.DONE) {
                done++;
            }
        }
        int pct = total == 0 ? 0 : Math.round((done * 100f) / total);
        binding.chartSummaryText.setText(done + " / " + total + " completed (" + pct + "%)");

        binding.workDoneChartView.setBuckets(buildChartBuckets(inRange, now, zone));
        workDoneTaskAdapter.submitList(inRange);
    }

    @NonNull
    private List<BarBucket> buildChartBuckets(
            @NonNull List<ReminderItem> inRange,
            long now,
            @NonNull ZoneId zone
    ) {
        List<BarBucket> buckets = new ArrayList<>();
        if (chartRange == RANGE_DAY) {
            String[] categories = new String[]{
                    TaskTypeClassifier.CAT_ASSESSMENT,
                    TaskTypeClassifier.CAT_INTERVIEW,
                    TaskTypeClassifier.CAT_PAYMENT,
                    TaskTypeClassifier.CAT_MEETING,
                    TaskTypeClassifier.CAT_IMPORTANT_WORK
            };
            String[] shortLabels = new String[]{"Test", "Intv", "Pay", "Meet", "Task"};
            for (int c = 0; c < categories.length; c++) {
                String cat = categories[c];
                int d = 0, p = 0, o = 0;
                for (ReminderItem item : inRange) {
                    if (!cat.equals(item.taskCategory)) {
                        continue;
                    }
                    if (item.status == ReminderItem.Status.DONE) d++;
                    else if (item.deadlineMillis < now) o++;
                    else p++;
                }
                buckets.add(new BarBucket(shortLabels[c], d, p, o));
            }
        } else if (chartRange == RANGE_MONTH) {
            for (int w = 0; w < 5; w++) {
                int d = 0, p = 0, o = 0;
                for (ReminderItem item : inRange) {
                    int dom = Instant.ofEpochMilli(item.deadlineMillis).atZone(zone).getDayOfMonth();
                    int weekIdx = Math.min(4, (dom - 1) / 7);
                    if (weekIdx != w) {
                        continue;
                    }
                    if (item.status == ReminderItem.Status.DONE) d++;
                    else if (item.deadlineMillis < now) o++;
                    else p++;
                }
                buckets.add(new BarBucket("W" + (w + 1), d, p, o));
            }
        } else {
            String[] letters = new String[]{"J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"};
            for (int m = 1; m <= 12; m++) {
                int d = 0, p = 0, o = 0;
                for (ReminderItem item : inRange) {
                    int month = Instant.ofEpochMilli(item.deadlineMillis).atZone(zone).getMonthValue();
                    if (month != m) {
                        continue;
                    }
                    if (item.status == ReminderItem.Status.DONE) d++;
                    else if (item.deadlineMillis < now) o++;
                    else p++;
                }
                buckets.add(new BarBucket(letters[m - 1], d, p, o));
            }
        }
        return buckets;
    }

    private void confirmRemove(long reminderId) {
        new AlertDialog.Builder(this)
                .setTitle(R.string.dialog_remove_title)
                .setMessage(R.string.dialog_remove_message)
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton(R.string.action_remove, (dialog, which) -> {
                    viewModel.removeReminder(reminderId);
                    Snackbar.make(binding.homeRoot, R.string.snackbar_removed, Snackbar.LENGTH_SHORT).show();
                })
                .show();
    }

    private void updateAdapterForActiveTab() {
        boolean isNotifications = activeTab == TAB_NOTIFICATIONS;
        binding.contentRecyclerView.setAdapter(isNotifications ? notificationAdapter : reminderAdapter);
        swipeHelper.attachToRecyclerView(isNotifications ? null : binding.contentRecyclerView);
        binding.notificationActionsRow.setVisibility(isNotifications ? View.VISIBLE : View.GONE);
    }

    private void observeViewModel() {
        viewModel.observeActiveReminders().observe(this, reminders -> {
            allActiveReminders = reminders == null ? Collections.emptyList() : reminders;
            updateSummaryLine();
            renderCurrentList();
        });

        viewModel.observeWorkDoneItems().observe(this, items -> {
            allWorkDoneItems = items == null ? Collections.emptyList() : items;
            renderWorkDoneDrawer();
        });

        viewModel.observeNotifications().observe(this, notifications -> {
            allNotifications = notifications == null ? Collections.emptyList() : notifications;
            if (activeTab == TAB_NOTIFICATIONS) {
                renderCurrentList();
            }
        });

        viewModel.observeUnreadNotificationCount().observe(this, count -> {
            int unread = count == null ? 0 : count;
            TabLayout.Tab notifTab = binding.tabLayout.getTabAt(TAB_NOTIFICATIONS);
            if (notifTab == null) {
                return;
            }
            if (unread > 0) {
                BadgeDrawable badge = notifTab.getOrCreateBadge();
                badge.setVisible(true);
                badge.setNumber(unread);
                badge.setBackgroundColor(ContextCompat.getColor(this, R.color.color_notif_badge));
            } else {
                notifTab.removeBadge();
            }
        });

        viewModel.getSyncState().observe(this, this::renderSyncState);

        viewModel.getAuthResolutionEvent().observe(this, event -> {
            if (event == null) {
                return;
            }
            PendingIntent pendingIntent = event.consume();
            if (pendingIntent == null) {
                return;
            }
            authConsentLauncher.launch(new IntentSenderRequest.Builder(pendingIntent.getIntentSender()).build());
        });
    }

    private void renderSyncState(HomeViewModel.SyncState state) {
        if (state == null) {
            return;
        }
        binding.loadingIndicator.setVisibility(state.syncing ? View.VISIBLE : View.GONE);
        binding.swipeRefreshLayout.setRefreshing(false);
        binding.refreshButton.setEnabled(!state.syncing);

        if (state.syncing) {
            binding.syncMetaText.setText(state.authorizing ? R.string.home_authorizing : R.string.home_syncing);
        } else {
            binding.syncMetaText.setText(
                    viewModel.getAccountEmail() + " · "
                            + DateUtils.formatSyncedAgo(state.syncedAtMillis, System.currentTimeMillis())
            );
        }

        if (state.errorResId != 0) {
            binding.errorBanner.setVisibility(View.VISIBLE);
            binding.errorBannerText.setText(state.errorResId);
            binding.errorActionButton.setText(
                    state.needsReconnect ? R.string.action_reconnect : R.string.action_retry
            );
        } else {
            binding.errorBanner.setVisibility(View.GONE);
        }
    }

    private void updateSummaryLine() {
        long now = System.currentTimeMillis();
        long endOfToday = DateUtils.endOfTodayMillis(now);
        long endOfWeek = DateUtils.endOfWeekMillis(now);
        int todayCount = 0;
        int weekCount = 0;

        for (ReminderItem item : allActiveReminders) {
            if (item.deadlineMillis >= now && item.deadlineMillis <= endOfToday) {
                todayCount++;
            }
            if (item.deadlineMillis > endOfToday && item.deadlineMillis <= endOfWeek) {
                weekCount++;
            }
        }
        binding.summaryText.setText(getString(R.string.home_summary_format, todayCount, weekCount));
    }

    private void renderCurrentList() {
        if (activeTab == TAB_NOTIFICATIONS) {
            notificationAdapter.submitList(new ArrayList<>(allNotifications));
            boolean empty = allNotifications.isEmpty();
            binding.emptyState.setVisibility(empty ? View.VISIBLE : View.GONE);
            binding.notificationActionsRow.setVisibility(empty ? View.GONE : View.VISIBLE);
            if (empty) {
                binding.emptyIcon.setImageResource(R.drawable.ic_bell);
                binding.emptyTitle.setText(R.string.notif_empty_title);
                binding.emptySubtitle.setText(R.string.notif_empty_subtitle);
            }
            return;
        }

        long now = System.currentTimeMillis();
        long endOfToday = DateUtils.endOfTodayMillis(now);
        long endOfWeek = DateUtils.endOfWeekMillis(now);
        List<ReminderItem> filtered = new ArrayList<>();

        for (ReminderItem item : allActiveReminders) {
            if (activeTab == TAB_OVERDUE && item.deadlineMillis < now) {
                filtered.add(item);
            } else if (activeTab == TAB_TODAY && item.deadlineMillis >= now && item.deadlineMillis <= endOfToday) {
                filtered.add(item);
            } else if (activeTab == TAB_WEEK && item.deadlineMillis > endOfToday && item.deadlineMillis <= endOfWeek) {
                filtered.add(item);
            } else if (activeTab == TAB_LATER && item.deadlineMillis > endOfWeek) {
                filtered.add(item);
            }
        }

        reminderAdapter.submitList(filtered);
        boolean empty = filtered.isEmpty();
        binding.emptyState.setVisibility(empty ? View.VISIBLE : View.GONE);
        if (empty) {
            binding.emptyIcon.setImageResource(R.drawable.ic_mail_outline);
            binding.emptyTitle.setText(R.string.home_empty_title);
            binding.emptySubtitle.setText(R.string.home_empty_subtitle);
        }
    }

    private void openDetail(long reminderId) {
        startActivity(new Intent(this, DetailActivity.class).putExtra(Constants.EXTRA_REMINDER_ID, reminderId));
    }

    private void showUndoSnackbar(long reminderId, int messageRes) {
        Snackbar.make(binding.homeRoot, messageRes, Snackbar.LENGTH_LONG)
                .setAction(R.string.action_undo, v -> viewModel.restoreActive(reminderId))
                .show();
    }

    private void showAccountMenu(View anchor) {
        PopupMenu popup = new PopupMenu(this, anchor);
        popup.getMenuInflater().inflate(R.menu.menu_account, popup.getMenu());
        MenuItem emailItem = popup.getMenu().findItem(R.id.action_account_email);
        if (emailItem != null) {
            emailItem.setTitle(viewModel.getAccountEmail());
        }
        popup.setOnMenuItemClickListener(item -> {
            if (item.getItemId() == R.id.action_open_work_done) {
                renderWorkDoneDrawer();
                binding.drawerLayout.openDrawer(GravityCompat.END);
                return true;
            }
            if (item.getItemId() == R.id.action_connections) {
                startActivity(new Intent(this, com.example.mailmind.ui.connections.ConnectionsActivity.class));
                return true;
            }
            if (item.getItemId() == R.id.action_check_updates) {
                checkForAppUpdateManual();
                return true;
            }
            if (item.getItemId() == R.id.action_sign_out) {
                viewModel.signOut(this::navigateToLogin);
                return true;
            }
            return false;
        });
        popup.show();
    }

    private void navigateToLogin() {
        Intent intent = new Intent(this, LoginActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
        startActivity(intent);
        finish();
    }

    private static String extractInitial(String displayName, String email) {
        String source = (displayName != null && !displayName.trim().isEmpty())
                ? displayName.trim()
                : (email != null ? email.trim() : "");
        return source.isEmpty() ? "?" : source.substring(0, 1).toUpperCase(Locale.getDefault());
    }
}
