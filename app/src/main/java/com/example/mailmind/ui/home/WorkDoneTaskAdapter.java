package com.example.mailmind.ui.home;

import android.graphics.Paint;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;

import androidx.annotation.NonNull;
import androidx.recyclerview.widget.DiffUtil;
import androidx.recyclerview.widget.ListAdapter;
import androidx.recyclerview.widget.RecyclerView;

import com.example.mailmind.analysis.TaskTypeClassifier;
import com.example.mailmind.data.db.ReminderItem;
import com.example.mailmind.databinding.ItemWorkDoneTaskBinding;
import com.example.mailmind.util.DateUtils;

public class WorkDoneTaskAdapter extends ListAdapter<ReminderItem, WorkDoneTaskAdapter.TaskViewHolder> {

    public interface Listener {
        void onDoneClick(@NonNull ReminderItem item);

        void onRemoveClick(@NonNull ReminderItem item);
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
                            && oldItem.status == newItem.status
                            && oldItem.deadlineMillis == newItem.deadlineMillis
                            && oldItem.taskCategory.equals(newItem.taskCategory);
                }
            };

    private final Listener listener;

    public WorkDoneTaskAdapter(@NonNull Listener listener) {
        super(DIFF_CALLBACK);
        this.listener = listener;
    }

    @NonNull
    @Override
    public TaskViewHolder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
        ItemWorkDoneTaskBinding binding = ItemWorkDoneTaskBinding.inflate(
                LayoutInflater.from(parent.getContext()),
                parent,
                false
        );
        return new TaskViewHolder(binding);
    }

    @Override
    public void onBindViewHolder(@NonNull TaskViewHolder holder, int position) {
        holder.bind(getItem(position), listener);
    }

    static final class TaskViewHolder extends RecyclerView.ViewHolder {

        private final ItemWorkDoneTaskBinding binding;

        TaskViewHolder(@NonNull ItemWorkDoneTaskBinding binding) {
            super(binding.getRoot());
            this.binding = binding;
        }

        void bind(@NonNull ReminderItem item, @NonNull Listener listener) {
            boolean done = item.status == ReminderItem.Status.DONE;
            binding.taskTitle.setText(item.title);
            if (done) {
                binding.taskTitle.setPaintFlags(binding.taskTitle.getPaintFlags() | Paint.STRIKE_THRU_TEXT_FLAG);
                binding.taskTitle.setAlpha(0.6f);
            } else {
                binding.taskTitle.setPaintFlags(binding.taskTitle.getPaintFlags() & ~Paint.STRIKE_THRU_TEXT_FLAG);
                binding.taskTitle.setAlpha(1f);
            }
            binding.taskMeta.setText(
                    TaskTypeClassifier.displayLabel(item.taskCategory)
                            + " · " + DateUtils.formatDeadline(item.deadlineMillis, System.currentTimeMillis())
            );
            binding.taskDoneBtn.setVisibility(done ? View.GONE : View.VISIBLE);
            binding.taskDoneBadge.setVisibility(done ? View.VISIBLE : View.GONE);
            binding.taskDoneBtn.setOnClickListener(v -> listener.onDoneClick(item));
            binding.taskRemoveBtn.setOnClickListener(v -> listener.onRemoveClick(item));
        }
    }
}
