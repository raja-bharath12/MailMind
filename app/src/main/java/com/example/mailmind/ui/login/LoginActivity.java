package com.example.mailmind.ui.login;

import android.content.Intent;
import android.os.Bundle;
import android.view.View;

import androidx.activity.EdgeToEdge;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.lifecycle.ViewModelProvider;

import com.example.mailmind.databinding.ActivityLoginBinding;
import com.example.mailmind.ui.home.HomeActivity;

public class LoginActivity extends AppCompatActivity {

    private ActivityLoginBinding binding;
    private LoginViewModel viewModel;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        com.example.mailmind.ui.common.SystemBarHelper.enableWhiteGestureBar(this);
        binding = ActivityLoginBinding.inflate(getLayoutInflater());
        setContentView(binding.getRoot());

        ViewCompat.setOnApplyWindowInsetsListener(binding.loginRoot, (view, windowInsets) -> {
            Insets insets = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            view.setPadding(insets.left, insets.top, insets.right, 0);
            com.example.mailmind.ui.common.SystemBarHelper.setBottomInsetMargin(view, insets.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        viewModel = new ViewModelProvider(this).get(LoginViewModel.class);
        viewModel.getUiState().observe(this, this::renderState);

        binding.signInButton.setOnClickListener(v -> viewModel.signIn(this));
    }

    private void renderState(LoginViewModel.UiState state) {
        if (state == null) {
            return;
        }
        if (state.status == LoginViewModel.Status.SIGNED_IN) {
            Intent intent = new Intent(this, HomeActivity.class);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
            startActivity(intent);
            finish();
            return;
        }

        boolean loading = state.status == LoginViewModel.Status.LOADING;
        binding.signInButton.setEnabled(!loading);
        binding.signInProgress.setVisibility(loading ? View.VISIBLE : View.INVISIBLE);
        binding.statusText.setVisibility(loading ? View.VISIBLE : View.INVISIBLE);

        if (state.status == LoginViewModel.Status.ERROR && state.errorResId != 0) {
            binding.errorCard.setVisibility(View.VISIBLE);
            binding.errorText.setText(state.errorResId);
        } else {
            binding.errorCard.setVisibility(View.GONE);
        }
    }
}
