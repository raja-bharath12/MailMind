package com.example.mailmind.ui.detail;

import android.content.Intent;
import android.content.res.ColorStateList;
import android.os.Bundle;
import android.view.View;

import androidx.activity.EdgeToEdge;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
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
import com.example.mailmind.databinding.ActivityDetailBinding;
import com.example.mailmind.ui.edit.EditReminderActivity;
import com.example.mailmind.util.Constants;
import com.example.mailmind.util.DateUtils;
import com.example.mailmind.util.GmailLinkHelper;
import com.google.android.material.snackbar.Snackbar;

public class DetailActivity extends AppCompatActivity {

    private ActivityDetailBinding binding;
    private MailRepository repository;
    private long reminderId;
    private ReminderItem currentItem;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        com.example.mailmind.ui.common.SystemBarHelper.enableWhiteGestureBar(this);
        binding = ActivityDetailBinding.inflate(getLayoutInflater());
        setContentView(binding.getRoot());

        ViewCompat.setOnApplyWindowInsetsListener(binding.detailRoot, (view, windowInsets) -> {
            Insets insets = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            view.setPadding(insets.left, insets.top, insets.right, 0);
            com.example.mailmind.ui.common.SystemBarHelper.setBottomInsetMargin(view, insets.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        binding.toolbar.setNavigationOnClickListener(v -> finish());
        reminderId = getIntent().getLongExtra(Constants.EXTRA_REMINDER_ID, -1L);
        if (reminderId <= 0L) {
            finish();
            return;
        }

        repository = new MailRepository(this, new GoogleAuthManager(), new GmailClient());
        repository.observeReminder(reminderId).observe(this, this::renderItem);

        binding.doneButton.setOnClickListener(v -> {
            repository.setReminderStatus(reminderId, ReminderItem.Status.DONE);
            finish();
        });
        binding.snoozeButton.setOnClickListener(v -> {
            repository.snoozeOneHour(reminderId);
            Snackbar.make(binding.detailRoot, R.string.snackbar_snoozed, Snackbar.LENGTH_SHORT).show();
        });
        binding.goToMailButton.setOnClickListener(v -> {
            if (!GmailLinkHelper.openInGmail(this, currentItem)) {
                Snackbar.make(binding.detailRoot, R.string.error_open_mail, Snackbar.LENGTH_SHORT).show();
            }
        });
        binding.replyButton.setOnClickListener(v -> {
            if (!GmailLinkHelper.replyToMail(this, currentItem)) {
                Snackbar.make(binding.detailRoot, R.string.error_reply_mail, Snackbar.LENGTH_SHORT).show();
            }
        });
        binding.editButton.setOnClickListener(v -> {
            Intent intent = new Intent(this, EditReminderActivity.class)
                    .putExtra(Constants.EXTRA_REMINDER_ID, reminderId);
            startActivity(intent);
        });
        binding.removeButton.setOnClickListener(v -> new AlertDialog.Builder(this)
                .setTitle(R.string.dialog_remove_title)
                .setMessage(R.string.dialog_remove_message)
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton(R.string.action_remove, (dialog, which) -> {
                    repository.removeReminder(reminderId);
                    finish();
                })
                .show());
        binding.importantFeedbackButton.setOnClickListener(v -> {
            repository.setUserFeedback(reminderId, 1);
            Snackbar.make(binding.detailRoot, R.string.snackbar_feedback_saved, Snackbar.LENGTH_SHORT).show();
        });
        binding.notImportantFeedbackButton.setOnClickListener(v -> {
            repository.setUserFeedback(reminderId, -1);
            Snackbar.make(binding.detailRoot, R.string.snackbar_feedback_saved, Snackbar.LENGTH_SHORT).show();
        });
    }

    private void renderItem(ReminderItem item) {
        currentItem = item;
        if (item == null) {
            binding.titleText.setText(R.string.detail_not_found);
            binding.goToMailButton.setVisibility(View.GONE);
            binding.replyButton.setVisibility(View.GONE);
            return;
        }
        binding.goToMailButton.setVisibility(GmailLinkHelper.canOpenInMail(item) ? View.VISIBLE : View.GONE);
        binding.replyButton.setVisibility(GmailLinkHelper.canReply(item) ? View.VISIBLE : View.GONE);
        long now = System.currentTimeMillis();
        binding.titleText.setText(item.title);
        binding.deadlineText.setText(
                DateUtils.formatDeadline(item.deadlineMillis, now)
                        + " (" + DateUtils.formatCountdown(item.deadlineMillis, now) + ")"
        );
        binding.priorityBadge.setText(item.priority.name() + " · " + item.score);
        binding.sourceBadge.setText(
                TaskTypeClassifier.displayLabel(item.taskCategory) + " · " + item.sourceType
        );
        binding.checkDateBadge.setVisibility(item.isUnsure ? View.VISIBLE : View.GONE);
        binding.sourceDeletedTag.setVisibility(item.sourceDeleted ? View.VISIBLE : View.GONE);
        binding.senderText.setText(item.sender.isEmpty() ? item.sourceId : item.sender);
        binding.sourceIdText.setText(item.sourceId);

        if (item.sourceSentence.isEmpty()) {
            binding.quoteLabel.setVisibility(View.GONE);
            binding.sourceSentenceText.setVisibility(View.GONE);
        } else {
            binding.quoteLabel.setVisibility(View.VISIBLE);
            binding.sourceSentenceText.setVisibility(View.VISIBLE);
            binding.sourceSentenceText.setText("\"" + item.sourceSentence + "\"");
        }

        int bgColor;
        int fgColor;
        if (item.priority == Priority.HIGH) {
            bgColor = R.color.color_prio_high_bg;
            fgColor = R.color.color_prio_high_fg;
        } else if (item.priority == Priority.LOW) {
            bgColor = R.color.color_prio_low_bg;
            fgColor = R.color.color_prio_low_fg;
        } else {
            bgColor = R.color.color_prio_medium_bg;
            fgColor = R.color.color_prio_medium_fg;
        }
        binding.priorityBadge.setBackgroundTintList(
                ColorStateList.valueOf(ContextCompat.getColor(this, bgColor))
        );
        binding.priorityBadge.setTextColor(ContextCompat.getColor(this, fgColor));
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (repository != null) {
            repository.shutdown();
        }
    }
}
