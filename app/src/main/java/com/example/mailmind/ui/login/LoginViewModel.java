package com.example.mailmind.ui.login;

import android.app.Activity;
import android.app.Application;

import androidx.annotation.NonNull;
import androidx.annotation.StringRes;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialUnsupportedException;
import androidx.credentials.exceptions.NoCredentialException;
import androidx.lifecycle.AndroidViewModel;
import androidx.lifecycle.LiveData;
import androidx.lifecycle.MutableLiveData;

import com.example.mailmind.R;
import com.example.mailmind.auth.GoogleAuthManager;

public class LoginViewModel extends AndroidViewModel {

    public enum Status {
        IDLE,
        LOADING,
        SIGNED_IN,
        ERROR
    }

    public static final class UiState {
        @NonNull
        public final Status status;
        @StringRes
        public final int errorResId;

        private UiState(@NonNull Status status, @StringRes int errorResId) {
            this.status = status;
            this.errorResId = errorResId;
        }

        static UiState idle() {
            return new UiState(Status.IDLE, 0);
        }

        static UiState loading() {
            return new UiState(Status.LOADING, 0);
        }

        static UiState signedIn() {
            return new UiState(Status.SIGNED_IN, 0);
        }

        static UiState error(@StringRes int errorResId) {
            return new UiState(Status.ERROR, errorResId);
        }
    }

    private final GoogleAuthManager authManager;
    private final MutableLiveData<UiState> uiState = new MutableLiveData<>(UiState.idle());

    public LoginViewModel(@NonNull Application application) {
        super(application);
        this.authManager = new GoogleAuthManager();
        if (authManager.isSignedIn(application)) {
            uiState.setValue(UiState.signedIn());
        } else if (!authManager.isWebClientIdConfigured()) {
            uiState.setValue(UiState.error(R.string.login_config_missing));
        }
    }

    @NonNull
    public LiveData<UiState> getUiState() {
        return uiState;
    }

    public void signIn(@NonNull Activity activity) {
        if (!authManager.isWebClientIdConfigured()) {
            uiState.setValue(UiState.error(R.string.login_config_missing));
            return;
        }
        uiState.setValue(UiState.loading());
        authManager.signInWithGoogle(activity, new GoogleAuthManager.SignInCallback() {
            @Override
            public void onSuccess(@NonNull String email, @NonNull String displayName) {
                uiState.setValue(UiState.signedIn());
            }

            @Override
            public void onError(@NonNull Exception error) {
                uiState.setValue(UiState.error(mapErrorMessage(error)));
            }
        });
    }

    @StringRes
    private static int mapErrorMessage(@NonNull Exception error) {
        if (error instanceof IllegalStateException
                && error.getMessage() != null
                && error.getMessage().contains("GOOGLE_WEB_CLIENT_ID")) {
            return R.string.login_config_missing;
        }
        if (error instanceof GetCredentialCancellationException) {
            return R.string.login_cancelled;
        }
        if (error instanceof NoCredentialException) {
            return R.string.login_no_credential;
        }
        if (error instanceof GetCredentialUnsupportedException) {
            return R.string.login_unsupported;
        }
        return R.string.login_generic_error;
    }
}
