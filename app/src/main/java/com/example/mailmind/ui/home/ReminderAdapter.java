package com.example.mailmind.ui.home;

import android.content.Context;
import android.content.res.ColorStateList;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;

import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.recyclerview.widget.DiffUtil;
import androidx.recyclerview.widget.ListAdapter;
import androidx.recyclerview.widget.RecyclerView;

import com.example.mailmind.R;
import com.example.mailmind.analysis.PriorityScorer.Priority;
import com.example.mailmind.analysis.TaskTypeClassifier;
import com.example.mailmind.data.db.ReminderItem;
import com.example.mailmind.databinding.ItemReminderCardBinding;
import com.example.mailmind.util.DateUtils;
import com.example.mailmind.util.GmailLinkHelper;

public class ReminderAdapter extends ListAdapter<ReminderItem, ReminderAdapter.ReminderViewHolder> {

    public interface Listener {
        void onItemClick(@NonNull ReminderItem item);

        void onDoneClick(@NonNull ReminderItem item);

        void onSnoozeClick(@NonNull ReminderItem item);

        void onRemoveClick(@NonNull ReminderItem item);

        void onGoToMailClick(@NonNull ReminderItem item);
    }

    private static final DiffUtil.ItemCallback<ReminderItem> DIFF_CALLBACK =
            new DiffUtil.ItemCallback<ReminderItem>() {
                @Override
                public boolean areItemsTheSame(@NonNull ReminderItem oldItem, @NonNull ReminderItem newItem) {
                    return oldItem.id == newItem.id;
                }

                @Override
                public boolean areContentsTheSame(@NonNull ReminderItem oldItem, @NonNull ReminderItem newItem) {
                    return oldItem.title.equals(newItem.title)
                            && oldItem.taskCategory.equals(newItem.taskCategory)
                            && oldItem.sender.equals(newItem.sender)
                            && oldItem.sourceSentence.equals(newItem.sourceSentence)
                            && oldItem.deadlineMillis == newItem.deadlineMillis
                            && oldItem.customRemindAtMillis == newItem.customRemindAtMillis
                            && oldItem.morningReminderEnabled == newItem.morningReminderEnabled
                            && oldItem.priority == newItem.priority
                            && oldItem.score == newItem.score
                            && oldItem.isUnsure == newItem.isUnsure
                            && oldItem.sourceDeleted == newItem.sourceDeleted
                            && oldItem.status == newItem.status;
                }
            };

    private final Listener listener;

    public ReminderAdapter(@NonNull Listener listener) {
        super(DIFF_CALLBACK);
        this.listener = listener;
    }

    @NonNull
    @Override
    public ReminderViewHolder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
        ItemReminderCardBinding binding = ItemReminderCardBinding.inflate(
                LayoutInflater.from(parent.getContext()),
                parent,
                false
        );
        return new ReminderViewHolder(binding);
    }

    @Override
    public void onBindViewHolder(@NonNull ReminderViewHolder holder, int position) {
        holder.bind(getItem(position), listener);
    }

    public ReminderItem getItemAt(int position) {
        return getItem(position);
    }

    static final class ReminderViewHolder extends RecyclerView.ViewHolder {

        private final ItemReminderCardBinding binding;

        ReminderViewHolder(@NonNull ItemReminderCardBinding binding) {
            super(binding.getRoot());
            this.binding = binding;
        }

        void bind(@NonNull ReminderItem item, @NonNull Listener listener) {
            Context context = itemView.getContext();
            long now = System.currentTimeMillis();

            applyPriorityColors(context, item.priority);
            binding.priorityChip.setText(item.priority.name());
            binding.categoryBadge.setText(TaskTypeClassifier.displayLabel(item.taskCategory));
            binding.morningBadge.setVisibility(item.morningReminderEnabled ? View.VISIBLE : View.GONE);
            binding.sourceBadge.setText(item.sourceType);
            binding.scoreText.setText(String.valueOf(item.score));
            binding.checkDateBadge.setVisibility(item.isUnsure ? View.VISIBLE : View.GONE);
            binding.sourceDeletedTag.setVisibility(item.sourceDeleted ? View.VISIBLE : View.GONE);

            binding.titleText.setText(item.title);
            String deadlineText = DateUtils.formatDeadline(item.deadlineMillis, now);
            String countdownText = DateUtils.formatCountdown(item.deadlineMillis, now);
            binding.deadlineText.setText(deadlineText + " (" + countdownText + ")");
            binding.senderText.setText(item.sender.isEmpty() ? item.sourceId : "From: " + item.sender);

            if (item.sourceSentence.isEmpty()) {
                binding.sourceSentenceText.setVisibility(View.GONE);
            } else {
                binding.sourceSentenceText.setVisibility(View.VISIBLE);
                binding.sourceSentenceText.setText("\"" + item.sourceSentence + "\"");
            }

            itemView.setOnClickListener(v -> listener.onItemClick(item));
            binding.doneButton.setOnClickListener(v -> listener.onDoneClick(item));
            binding.snoozeButton.setOnClickListener(v -> listener.onSnoozeClick(item));
            binding.removeButton.setOnClickListener(v -> listener.onRemoveClick(item));
            binding.goToMailButton.setVisibility(GmailLinkHelper.canOpenInMail(item) ? View.VISIBLE : View.GONE);
            binding.goToMailButton.setOnClickListener(v -> listener.onGoToMailClick(item));
            itemView.setContentDescription(
                    item.priority.name() + " priority, " + TaskTypeClassifier.displayLabel(item.taskCategory)
                            + ", " + item.title + ", due " + deadlineText
            );
        }

        private void applyPriorityColors(@NonNull Context context, @NonNull Priority priority) {
            int stripColor;
            int bgColor;
            int fgColor;
            if (priority == Priority.HIGH) {
                stripColor = R.color.color_prio_high;
                bgColor = R.color.color_prio_high_bg;
                fgColor = R.color.color_prio_high_fg;
            } else if (priority == Priority.LOW) {
                stripColor = R.color.color_prio_low;
                bgColor = R.color.color_prio_low_bg;
                fgColor = R.color.color_prio_low_fg;
            } else {
                stripColor = R.color.color_prio_medium;
                bgColor = R.color.color_prio_medium_bg;
                fgColor = R.color.color_prio_medium_fg;
            }
            binding.priorityStrip.setBackgroundColor(ContextCompat.getColor(context, stripColor));
            binding.priorityChip.setBackgroundTintList(
                    ColorStateList.valueOf(ContextCompat.getColor(context, bgColor))
            );
            binding.priorityChip.setTextColor(ContextCompat.getColor(context, fgColor));
        }
    }
}
