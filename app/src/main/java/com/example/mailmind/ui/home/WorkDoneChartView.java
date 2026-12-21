package com.example.mailmind.ui.home;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.util.AttributeSet;
import android.util.TypedValue;
import android.view.View;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.content.ContextCompat;

import com.example.mailmind.R;

import java.util.Collections;
import java.util.List;

public class WorkDoneChartView extends View {

    public static final class BarBucket {
        @NonNull
        public final String label;
        public final int completed;
        public final int pending;
        public final int overdue;

        public BarBucket(@NonNull String label, int completed, int pending, int overdue) {
            this.label = label;
            this.completed = completed;
            this.pending = pending;
            this.overdue = overdue;
        }

        public int total() {
            return completed + pending + overdue;
        }
    }

    private final Paint donePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint pendingPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint overduePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint axisPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint labelPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF barRect = new RectF();

    private List<BarBucket> buckets = Collections.emptyList();

    public WorkDoneChartView(@NonNull Context context) {
        super(context);
        init(context);
    }

    public WorkDoneChartView(@NonNull Context context, @Nullable AttributeSet attrs) {
        super(context, attrs);
        init(context);
    }

    public WorkDoneChartView(@NonNull Context context, @Nullable AttributeSet attrs, int defStyleAttr) {
        super(context, attrs, defStyleAttr);
        init(context);
    }

    private void init(@NonNull Context context) {
        donePaint.setColor(ContextCompat.getColor(context, R.color.color_prio_low));
        pendingPaint.setColor(ContextCompat.getColor(context, R.color.color_primary));
        overduePaint.setColor(ContextCompat.getColor(context, R.color.color_prio_high));
        axisPaint.setColor(ContextCompat.getColor(context, R.color.color_outline));
        axisPaint.setStrokeWidth(dp(1f));
        labelPaint.setColor(ContextCompat.getColor(context, R.color.color_text_secondary));
        labelPaint.setTextAlign(Paint.Align.CENTER);
        labelPaint.setTextSize(sp(10f));
    }

    public void setBuckets(@NonNull List<BarBucket> buckets) {
        this.buckets = buckets;
        invalidate();
    }

    @Override
    protected void onDraw(@NonNull Canvas canvas) {
        super.onDraw(canvas);
        int width = getWidth();
        int height = getHeight();
        if (width <= 0 || height <= 0 || buckets.isEmpty()) {
            return;
        }

        float padH = dp(10f);
        float baselineY = height - dp(24f);
        float topY = dp(12f);
        float chartHeight = Math.max(dp(20f), baselineY - topY);

        canvas.drawLine(padH, baselineY, width - padH, baselineY, axisPaint);

        int maxTotal = 1;
        for (BarBucket bucket : buckets) {
            if (bucket.total() > maxTotal) {
                maxTotal = bucket.total();
            }
        }

        float slotWidth = (width - 2f * padH) / buckets.size();
        float barWidth = Math.min(dp(24f), slotWidth * 0.56f);
        float radius = dp(3f);

        for (int i = 0; i < buckets.size(); i++) {
            BarBucket bucket = buckets.get(i);
            float centerX = padH + i * slotWidth + slotWidth / 2f;
            float left = centerX - barWidth / 2f;
            float right = centerX + barWidth / 2f;
            float currentBottom = baselineY;

            if (bucket.completed > 0) {
                float h = (bucket.completed / (float) maxTotal) * chartHeight;
                barRect.set(left, currentBottom - h, right, currentBottom);
                canvas.drawRoundRect(barRect, radius, radius, donePaint);
                currentBottom -= h;
            }
            if (bucket.pending > 0) {
                float h = (bucket.pending / (float) maxTotal) * chartHeight;
                barRect.set(left, currentBottom - h, right, currentBottom);
                canvas.drawRoundRect(barRect, radius, radius, pendingPaint);
                currentBottom -= h;
            }
            if (bucket.overdue > 0) {
                float h = (bucket.overdue / (float) maxTotal) * chartHeight;
                barRect.set(left, currentBottom - h, right, currentBottom);
                canvas.drawRoundRect(barRect, radius, radius, overduePaint);
            }

            canvas.drawText(bucket.label, centerX, height - dp(8f), labelPaint);
        }
    }

    private float dp(float value) {
        return TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                value,
                getResources().getDisplayMetrics()
        );
    }

    private float sp(float value) {
        return TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_SP,
                value,
                getResources().getDisplayMetrics()
        );
    }
}
