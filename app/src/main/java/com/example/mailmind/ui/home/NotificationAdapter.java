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
import com.example.mailmind.data.db.NotificationEntry;
import com.example.mailmind.databinding.ItemNotificationCardBinding;
import com.example.mailmind.util.DateUtils;

public class NotificationAdapter extends ListAdapter<NotificationEntry, NotificationAdapter.NotificationViewHolder> {

    public interface Listener {
        void onNotificationClick(@NonNull NotificationEntry entry);

        void onDoneClick(@NonNull NotificationEntry entry);

        void onSnoozeClick(@NonNull NotificationEntry entry);
    }

    private static final DiffUtil.ItemCallback<NotificationEntry> DIFF_CALLBACK =
            new DiffUtil.ItemCallback<NotificationEntry>() {
                @Override
                public boolean areItemsTheSame(@NonNull NotificationEntry oldItem, @NonNull NotificationEntry newItem) {
                    return oldItem.id == newItem.id;
                }

                @Override
                public boolean areContentsTheSame(@NonNull NotificationEntry oldItem, @NonNull NotificationEntry newItem) {
                    return oldItem.isRead == newItem.isRead
                            && oldItem.title.equals(newItem.title)
                            && oldItem.message.equals(newItem.message)
                            && oldItem.firedAtMillis == newItem.firedAtMillis
                            && oldItem.priority == newItem.priority;
                }
            };

    private final Listener listener;

    public NotificationAdapter(@NonNull Listener listener) {
        super(DIFF_CALLBACK);
        this.listener = listener;
    }

    @NonNull
    @Override
    public NotificationViewHolder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
        ItemNotificationCardBinding binding = ItemNotificationCardBinding.inflate(
                LayoutInflater.from(parent.getContext()),
                parent,
                false
        );
        return new NotificationViewHolder(binding);
    }

    @Override
    public void onBindViewHolder(@NonNull NotificationViewHolder holder, int position) {
        holder.bind(getItem(position), listener);
    }

    static final class NotificationViewHolder extends RecyclerView.ViewHolder {

        private final ItemNotificationCardBinding binding;

        NotificationViewHolder(@NonNull ItemNotificationCardBinding binding) {
            super(binding.getRoot());
            this.binding = binding;
        }

        void bind(@NonNull NotificationEntry entry, @NonNull Listener listener) {
            Context context = itemView.getContext();
            long now = System.currentTimeMillis();

            binding.unreadDot.setVisibility(entry.isRead ? View.GONE : View.VISIBLE);
            int cardBg = entry.isRead ? R.color.color_surface : R.color.color_notif_unread_bg;
            int stroke = entry.isRead ? R.color.color_outline_subtle : R.color.color_primary;
            binding.notificationCard.setCardBackgroundColor(ContextCompat.getColor(context, cardBg));
            binding.notificationCard.setStrokeColor(ContextCompat.getColor(context, stroke));

            int bgColor;
            int fgColor;
            if (entry.priority == Priority.HIGH) {
                bgColor = R.color.color_prio_high_bg;
                fgColor = R.color.color_prio_high_fg;
            } else if (entry.priority == Priority.LOW) {
                bgColor = R.color.color_prio_low_bg;
                fgColor = R.color.color_prio_low_fg;
            } else {
                bgColor = R.color.color_prio_medium_bg;
                fgColor = R.color.color_prio_medium_fg;
            }
            binding.notifPriorityBadge.setText(entry.priority.name());
            binding.notifPriorityBadge.setBackgroundTintList(
                    ColorStateList.valueOf(ContextCompat.getColor(context, bgColor))
            );
            binding.notifPriorityBadge.setTextColor(ContextCompat.getColor(context, fgColor));

            binding.notifSourceBadge.setText(entry.sourceType);
            binding.firedTimeText.setText(DateUtils.formatRelativeOrDate(entry.firedAtMillis, now));
            binding.notifTitleText.setText(entry.title);
            binding.notifMessageText.setText(entry.message);
            binding.notifSenderText.setText(entry.sender.isEmpty() ? entry.sourceType : entry.sender);

            itemView.setOnClickListener(v -> listener.onNotificationClick(entry));
            binding.notifDoneButton.setOnClickListener(v -> listener.onDoneClick(entry));
            binding.notifSnoozeButton.setOnClickListener(v -> listener.onSnoozeClick(entry));
        }
    }
}
