package com.example.mailmind.ui.common;

import android.graphics.Color;
import android.os.Build;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;

import androidx.activity.ComponentActivity;
import androidx.activity.EdgeToEdge;
import androidx.activity.SystemBarStyle;
import androidx.annotation.NonNull;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

/**
 * Forces the bottom system gesture / navigation bar area to crisp white (#FFFFFF)
 * with dark bar icons across Android 10–15 edge-to-edge screens.
 */
public final class SystemBarHelper {

    private SystemBarHelper() {
    }

    public static void enableWhiteGestureBar(@NonNull ComponentActivity activity) {
        EdgeToEdge.enable(
                activity,
                SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
                SystemBarStyle.light(Color.WHITE, Color.WHITE)
        );
        Window window = activity.getWindow();
        window.getDecorView().setBackgroundColor(Color.WHITE);
        window.setNavigationBarColor(Color.WHITE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setNavigationBarContrastEnforced(false);
        }
        WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(window, window.getDecorView());
        if (controller != null) {
            controller.setAppearanceLightNavigationBars(true);
        }
    }

    public static void setBottomInsetMargin(@NonNull View view, int bottomInset) {
        ViewGroup.LayoutParams rawParams = view.getLayoutParams();
        if (rawParams instanceof ViewGroup.MarginLayoutParams) {
            ViewGroup.MarginLayoutParams params = (ViewGroup.MarginLayoutParams) rawParams;
            if (params.bottomMargin != bottomInset) {
                params.bottomMargin = bottomInset;
                view.setLayoutParams(params);
            }
        }
    }
}
