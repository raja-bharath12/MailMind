package com.example.mailmind.auth;

import android.accounts.Account;
import android.app.Activity;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.CancellationSignal;
import android.util.Base64;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.content.ContextCompat;
import androidx.credentials.ClearCredentialStateRequest;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.ClearCredentialException;
import androidx.credentials.exceptions.GetCredentialException;

import com.example.mailmind.BuildConfig;
import com.example.mailmind.util.Constants;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.ClearTokenRequest;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.Scope;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException;

import java.security.SecureRandom;
import java.util.Collections;

public class GoogleAuthManager {

    private static final String TAG = "GoogleAuthManager";
    private static final SecureRandom SECURE_RANDOM = new SecureRandom();

    public interface SignInCallback {
        void onSuccess(@NonNull String email, @NonNull String displayName);

        void onError(@NonNull Exception error);
    }

    public interface AuthTokenCallback {
        void onTokenReady(@NonNull String accessToken);

        void onResolutionRequired(@NonNull PendingIntent pendingIntent);

        void onFailure(@NonNull Exception error);
    }

    public interface SignOutCallback {
        void onComplete();
    }

    public boolean isWebClientIdConfigured() {
        String clientId = BuildConfig.GOOGLE_WEB_CLIENT_ID;
        return clientId != null
                && !clientId.trim().isEmpty()
                && !clientId.startsWith("YOUR_");
    }

    public void signInWithGoogle(@NonNull Activity activity, @NonNull SignInCallback callback) {
        if (!isWebClientIdConfigured()) {
            callback.onError(new IllegalStateException("GOOGLE_WEB_CLIENT_ID is not configured"));
            return;
        }

        CredentialManager credentialManager = CredentialManager.create(activity);
        GetSignInWithGoogleOption signInOption = new GetSignInWithGoogleOption.Builder(
                BuildConfig.GOOGLE_WEB_CLIENT_ID.trim()
        )
                .setNonce(generateSecureNonce())
                .build();

        GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(signInOption)
                .build();

        credentialManager.getCredentialAsync(
                activity,
                request,
                new CancellationSignal(),
                ContextCompat.getMainExecutor(activity),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override
                    public void onResult(@NonNull GetCredentialResponse response) {
                        handleSignInResponse(activity, response, callback);
                    }

                    @Override
                    public void onError(@NonNull GetCredentialException e) {
                        Log.w(TAG, "Credential Manager sign-in failed: " + e.getClass().getSimpleName());
                        callback.onError(e);
                    }
                }
        );
    }

    private void handleSignInResponse(
            @NonNull Context context,
            @NonNull GetCredentialResponse response,
            @NonNull SignInCallback callback
    ) {
        Credential credential = response.getCredential();
        String type = credential.getType();
        if (!(credential instanceof CustomCredential)
                || (!GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(type)
                && !GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_SIWG_CREDENTIAL.equals(type))) {
            callback.onError(new IllegalStateException("Unexpected credential type returned"));
            return;
        }
        try {
            GoogleIdTokenCredential googleCredential = GoogleIdTokenCredential.createFrom(credential.getData());
            String email = googleCredential.getEmail();
            if (email == null || email.trim().isEmpty()) {
                callback.onError(new IllegalStateException("Google credential did not include an email address"));
                return;
            }
            String displayName = googleCredential.getDisplayName() != null
                    ? googleCredential.getDisplayName()
                    : "";
            saveSession(context, email, displayName);
            callback.onSuccess(email, displayName);
        } catch (Exception e) {
            // googleid 1.2.1 omits @Throws on createFrom(), so Java cannot catch GoogleIdTokenParsingException directly.
            if (e instanceof GoogleIdTokenParsingException) {
                Log.w(TAG, "Failed to parse Google ID token credential");
            } else {
                Log.w(TAG, "Unexpected credential error: " + e.getClass().getSimpleName());
            }
            callback.onError(e);
        }
    }

    public void authorizeGmailReadOnly(
            @NonNull Context context,
            @NonNull String accountEmail,
            @NonNull AuthTokenCallback callback
    ) {
        AuthorizationRequest request = AuthorizationRequest.builder()
                .setRequestedScopes(Collections.singletonList(new Scope(Constants.GMAIL_READONLY_SCOPE)))
                .setAccount(new Account(accountEmail, Constants.GOOGLE_ACCOUNT_TYPE))
                .build();

        Identity.getAuthorizationClient(context)
                .authorize(request)
                .addOnSuccessListener(result -> {
                    if (result.hasResolution()) {
                        PendingIntent pendingIntent = result.getPendingIntent();
                        if (pendingIntent != null) {
                            callback.onResolutionRequired(pendingIntent);
                        } else {
                            callback.onFailure(new IllegalStateException("Authorization resolution missing"));
                        }
                        return;
                    }
                    String accessToken = result.getAccessToken();
                    if (accessToken == null || accessToken.isEmpty()) {
                        callback.onFailure(new IllegalStateException("No access token returned"));
                        return;
                    }
                    callback.onTokenReady(accessToken);
                })
                .addOnFailureListener(e -> {
                    Log.w(TAG, "Gmail authorization request failed: " + e.getClass().getSimpleName());
                    callback.onFailure(e);
                });
    }

    @NonNull
    public String extractTokenFromIntent(@NonNull Context context, @Nullable Intent data) throws ApiException {
        AuthorizationResult result = Identity.getAuthorizationClient(context)
                .getAuthorizationResultFromIntent(data);
        String accessToken = result.getAccessToken();
        if (accessToken == null || accessToken.isEmpty()) {
            throw new IllegalStateException("Authorized response did not include an access token");
        }
        return accessToken;
    }

    public void clearInvalidToken(
            @NonNull Context context,
            @NonNull String accessToken,
            @NonNull Runnable onComplete
    ) {
        ClearTokenRequest request = ClearTokenRequest.builder()
                .setToken(accessToken)
                .build();
        Identity.getAuthorizationClient(context)
                .clearToken(request)
                .addOnCompleteListener(task -> onComplete.run());
    }

    public void signOut(@NonNull Context context, @NonNull SignOutCallback callback) {
        clearSession(context);
        CredentialManager credentialManager = CredentialManager.create(context);
        credentialManager.clearCredentialStateAsync(
                new ClearCredentialStateRequest(),
                new CancellationSignal(),
                ContextCompat.getMainExecutor(context),
                new CredentialManagerCallback<Void, ClearCredentialException>() {
                    @Override
                    public void onResult(@NonNull Void result) {
                        callback.onComplete();
                    }

                    @Override
                    public void onError(@NonNull ClearCredentialException e) {
                        Log.w(TAG, "Failed to clear credential state: " + e.getClass().getSimpleName());
                        callback.onComplete();
                    }
                }
        );
    }

    // Store only non-secret account profile metadata; access tokens are never persisted.
    public void saveSession(@NonNull Context context, @NonNull String email, @NonNull String displayName) {
        getPrefs(context).edit()
                .putBoolean(Constants.KEY_SIGNED_IN, true)
                .putString(Constants.KEY_ACCOUNT_EMAIL, email)
                .putString(Constants.KEY_ACCOUNT_DISPLAY_NAME, displayName)
                .apply();
    }

    public boolean isSignedIn(@NonNull Context context) {
        SharedPreferences prefs = getPrefs(context);
        String email = prefs.getString(Constants.KEY_ACCOUNT_EMAIL, "");
        return prefs.getBoolean(Constants.KEY_SIGNED_IN, false)
                && email != null
                && !email.isEmpty();
    }

    @NonNull
    public String getSignedInEmail(@NonNull Context context) {
        String email = getPrefs(context).getString(Constants.KEY_ACCOUNT_EMAIL, "");
        return email == null ? "" : email;
    }

    @NonNull
    public String getSignedInDisplayName(@NonNull Context context) {
        String name = getPrefs(context).getString(Constants.KEY_ACCOUNT_DISPLAY_NAME, "");
        return name == null ? "" : name;
    }

    public void clearSession(@NonNull Context context) {
        getPrefs(context).edit().clear().apply();
    }

    private static SharedPreferences getPrefs(@NonNull Context context) {
        return context.getApplicationContext()
                .getSharedPreferences(Constants.PREFS_SESSION, Context.MODE_PRIVATE);
    }

    @NonNull
    private static String generateSecureNonce() {
        byte[] bytes = new byte[32];
        SECURE_RANDOM.nextBytes(bytes);
        return Base64.encodeToString(bytes, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    }
}
