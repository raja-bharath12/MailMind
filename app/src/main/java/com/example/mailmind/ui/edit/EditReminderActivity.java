package com.example.mailmind.ui.edit;

import android.app.DatePickerDialog;
import android.app.TimePickerDialog;
import android.os.Bundle;
import android.text.TextUtils;
import android.widget.ArrayAdapter;

import androidx.activity.EdgeToEdge;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import com.example.mailmind.R;
import com.example.mailmind.analysis.PriorityScorer.Priority;
import com.example.mailmind.analysis.TaskTypeClassifier;
import com.example.mailmind.auth.GoogleAuthManager;
import com.example.mailmind.data.db.ReminderItem;
import com.example.mailmind.data.gmail.GmailClient;
import com.example.mailmind.data.repo.MailRepository;
import com.example.mailmind.databinding.ActivityEditReminderBinding;
import com.example.mailmind.util.Constants;
import com.example.mailmind.util.DateUtils;

import java.util.Calendar;

public class EditReminderActivity extends AppCompatActivity {

    private static final String[] CATEGORY_CODES = new String[]{
            TaskTypeClassifier.CAT_ASSESSMENT,
            TaskTypeClassifier.CAT_INTERVIEW,
            TaskTypeClassifier.CAT_PAYMENT,
            TaskTypeClassifier.CAT_MEETING,
            TaskTypeClassifier.CAT_IMPORTANT_WORK
    };

    private ActivityEditReminderBinding binding;
    private MailRepository repository;
    private long editingReminderId = -1L;
    private final Calendar selectedCalendar = Calendar.getInstance();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        com.example.mailmind.ui.common.SystemBarHelper.enableWhiteGestureBar(this);
        binding = ActivityEditReminderBinding.inflate(getLayoutInflater());
        setContentView(binding.getRoot());

        ViewCompat.setOnApplyWindowInsetsListener(binding.editRoot, (view, windowInsets) -> {
            Insets insets = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            view.setPadding(insets.left, insets.top, insets.right, 0);
            com.example.mailmind.ui.common.SystemBarHelper.setBottomInsetMargin(view, insets.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        binding.toolbar.setNavigationOnClickListener(v -> finish());
        repository = new MailRepository(this, new GoogleAuthManager(), new GmailClient());

        selectedCalendar.add(Calendar.HOUR_OF_DAY, 1);
        selectedCalendar.set(Calendar.SECOND, 0);
        selectedCalendar.set(Calendar.MILLISECOND, 0);

        String[] categoryLabels = new String[]{
                TaskTypeClassifier.displayLabel(TaskTypeClassifier.CAT_ASSESSMENT),
                TaskTypeClassifier.displayLabel(TaskTypeClassifier.CAT_INTERVIEW),
                TaskTypeClassifier.displayLabel(TaskTypeClassifier.CAT_PAYMENT),
                TaskTypeClassifier.displayLabel(TaskTypeClassifier.CAT_MEETING),
                TaskTypeClassifier.displayLabel(TaskTypeClassifier.CAT_IMPORTANT_WORK)
        };
        binding.categoryDropdown.setAdapter(
                new ArrayAdapter<>(this, android.R.layout.simple_list_item_1, categoryLabels)
        );
        binding.categoryDropdown.setText(categoryLabels[4], false);

        String[] priorities = new String[]{Priority.HIGH.name(), Priority.MEDIUM.name(), Priority.LOW.name()};
        binding.priorityDropdown.setAdapter(
                new ArrayAdapter<>(this, android.R.layout.simple_list_item_1, priorities)
        );
        binding.priorityDropdown.setText(Priority.MEDIUM.name(), false);

        editingReminderId = getIntent().getLongExtra(Constants.EXTRA_REMINDER_ID, -1L);
        if (editingReminderId > 0L) {
            binding.toolbar.setTitle(R.string.edit_title_existing);
            repository.observeReminder(editingReminderId).observe(this, this::populateExisting);
        } else {
            applySharePrefillExtras();
        }

        updateDateTimeLabels();
        binding.pickDateButton.setOnClickListener(v -> openDatePicker());
        binding.pickTimeButton.setOnClickListener(v -> openTimePicker());
        binding.useCustomAlertCheckbox.setOnCheckedChangeListener((buttonView, checked) -> updateDateTimeLabels());
        binding.saveButton.setOnClickListener(v -> saveReminder());
    }

    private void applySharePrefillExtras() {
        String prefillTitle = getIntent().getStringExtra(Constants.EXTRA_PREFILL_TITLE);
        String prefillSender = getIntent().getStringExtra(Constants.EXTRA_PREFILL_SENDER);
        String prefillNote = getIntent().getStringExtra(Constants.EXTRA_PREFILL_NOTE);
        String prefillCategory = getIntent().getStringExtra(Constants.EXTRA_PREFILL_CATEGORY);
        long prefillDeadline = getIntent().getLongExtra(Constants.EXTRA_PREFILL_DEADLINE, 0L);

        if (prefillTitle != null && !prefillTitle.trim().isEmpty()) {
            binding.titleInput.setText(prefillTitle.trim());
        }
        if (prefillSender != null && !prefillSender.trim().isEmpty()) {
            binding.senderInput.setText(prefillSender.trim());
        }
        if (prefillNote != null && !prefillNote.trim().isEmpty()) {
            binding.noteInput.setText(prefillNote.trim());
        }
        if (prefillCategory != null && !prefillCategory.trim().isEmpty()) {
            binding.categoryDropdown.setText(TaskTypeClassifier.displayLabel(prefillCategory), false);
        }
        if (prefillDeadline > 0L) {
            selectedCalendar.setTimeInMillis(prefillDeadline);
        }
    }

    private void populateExisting(ReminderItem item) {
        if (item == null) {
            return;
        }
        binding.titleInput.setText(item.title);
        binding.categoryDropdown.setText(TaskTypeClassifier.displayLabel(item.taskCategory), false);
        binding.senderInput.setText(item.sender);
        binding.noteInput.setText(item.sourceSentence);
        binding.priorityDropdown.setText(item.priority.name(), false);
        selectedCalendar.setTimeInMillis(item.deadlineMillis);
        binding.useCustomAlertCheckbox.setChecked(item.customRemindAtMillis > 0L);
        binding.morningAlertCheckbox.setChecked(item.morningReminderEnabled);
        binding.followupAlertCheckbox.setChecked(item.followupCheckEnabled);
        updateDateTimeLabels();
    }

    private void openDatePicker() {
        new DatePickerDialog(
                this,
                (view, year, month, dayOfMonth) -> {
                    selectedCalendar.set(Calendar.YEAR, year);
                    selectedCalendar.set(Calendar.MONTH, month);
                    selectedCalendar.set(Calendar.DAY_OF_MONTH, dayOfMonth);
                    updateDateTimeLabels();
                },
                selectedCalendar.get(Calendar.YEAR),
                selectedCalendar.get(Calendar.MONTH),
                selectedCalendar.get(Calendar.DAY_OF_MONTH)
        ).show();
    }

    private void openTimePicker() {
        new TimePickerDialog(
                this,
                (view, hourOfDay, minute) -> {
                    selectedCalendar.set(Calendar.HOUR_OF_DAY, hourOfDay);
                    selectedCalendar.set(Calendar.MINUTE, minute);
                    selectedCalendar.set(Calendar.SECOND, 0);
                    selectedCalendar.set(Calendar.MILLISECOND, 0);
                    updateDateTimeLabels();
                },
                selectedCalendar.get(Calendar.HOUR_OF_DAY),
                selectedCalendar.get(Calendar.MINUTE),
                false
        ).show();
    }

    private void updateDateTimeLabels() {
        long millis = selectedCalendar.getTimeInMillis();
        String label = DateUtils.formatDeadline(millis, System.currentTimeMillis());
        binding.pickDateButton.setText(label.split(",")[0]);
        int commaIdx = label.indexOf(',');
        binding.pickTimeButton.setText(commaIdx >= 0 ? label.substring(commaIdx + 1).trim() : label);

        if (binding.useCustomAlertCheckbox.isChecked()) {
            binding.alertSummaryText.setText("WhatsApp-style alert triggers at " + label + ".");
        } else {
            binding.alertSummaryText.setText(R.string.edit_use_default_offsets);
        }
    }

    private void saveReminder() {
        String title = binding.titleInput.getText() == null ? "" : binding.titleInput.getText().toString().trim();
        if (TextUtils.isEmpty(title)) {
            binding.titleLayout.setError(getString(R.string.edit_error_title_required));
            return;
        }
        binding.titleLayout.setError(null);

        String sender = binding.senderInput.getText() == null ? "" : binding.senderInput.getText().toString().trim();
        String note = binding.noteInput.getText() == null ? "" : binding.noteInput.getText().toString().trim();
        String taskCategory = resolveCategoryCode(binding.categoryDropdown.getText().toString().trim());
        long deadlineMillis = selectedCalendar.getTimeInMillis();
        long remindAtMillis = binding.useCustomAlertCheckbox.isChecked() ? deadlineMillis : 0L;
        boolean morningEnabled = binding.morningAlertCheckbox.isChecked();
        boolean followupEnabled = binding.followupAlertCheckbox.isChecked();

        Priority priority;
        try {
            priority = Priority.valueOf(binding.priorityDropdown.getText().toString().trim());
        } catch (IllegalArgumentException ignored) {
            priority = Priority.MEDIUM;
        }

        if (editingReminderId > 0L) {
            repository.updateReminder(
                    editingReminderId,
                    title,
                    taskCategory,
                    deadlineMillis,
                    remindAtMillis,
                    morningEnabled,
                    followupEnabled,
                    priority,
                    this::finish
            );
        } else {
            repository.saveManualReminder(
                    title,
                    sender,
                    note,
                    taskCategory,
                    deadlineMillis,
                    remindAtMillis,
                    morningEnabled,
                    followupEnabled,
                    priority,
                    this::finish
            );
        }
    }

    private static String resolveCategoryCode(String label) {
        for (String code : CATEGORY_CODES) {
            if (TaskTypeClassifier.displayLabel(code).equalsIgnoreCase(label)) {
                return code;
            }
        }
        return TaskTypeClassifier.CAT_IMPORTANT_WORK;
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (repository != null) {
            repository.shutdown();
        }
    }
}
