package com.example.mailmind.source;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

public class SourceFetchException extends RuntimeException {

    public enum ErrorKind {
        UNAUTHORIZED,
        FORBIDDEN,
        RATE_LIMITED,
        NETWORK,
        SERVER,
        UNKNOWN
    }

    @NonNull
    private final ErrorKind errorKind;
    private final int httpStatus;

    public SourceFetchException(@NonNull ErrorKind errorKind, int httpStatus, @Nullable String message) {
        super(message);
        this.errorKind = errorKind;
        this.httpStatus = httpStatus;
    }

    public SourceFetchException(@NonNull ErrorKind errorKind, int httpStatus, @Nullable String message, @Nullable Throwable cause) {
        super(message, cause);
        this.errorKind = errorKind;
        this.httpStatus = httpStatus;
    }

    @NonNull
    public ErrorKind getErrorKind() {
        return errorKind;
    }

    public int getHttpStatus() {
        return httpStatus;
    }
}
