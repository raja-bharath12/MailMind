package com.example.mailmind.data.gmail;

import java.util.List;

import retrofit2.Call;
import retrofit2.http.GET;
import retrofit2.http.Header;
import retrofit2.http.Path;
import retrofit2.http.Query;

public interface GmailApiService {

    @GET("gmail/v1/users/me/messages")
    Call<GmailModels.MessageListResponse> listMessages(
            @Header("Authorization") String authorization,
            @Query("q") String query,
            @Query("maxResults") int maxResults,
            @Query("pageToken") String pageToken
    );

    @GET("gmail/v1/users/me/messages/{id}")
    Call<GmailModels.MessageResponse> getMessageMetadata(
            @Header("Authorization") String authorization,
            @Path("id") String messageId,
            @Query("format") String format,
            @Query("metadataHeaders") List<String> metadataHeaders
    );

    @GET("gmail/v1/users/me/messages/{id}")
    Call<GmailModels.MessageResponse> getMessageFull(
            @Header("Authorization") String authorization,
            @Path("id") String messageId,
            @Query("format") String format
    );

    @GET("gmail/v1/users/me/profile")
    Call<GmailModels.ProfileResponse> getProfile(
            @Header("Authorization") String authorization
    );

    @GET("gmail/v1/users/me/history")
    Call<GmailModels.HistoryListResponse> listHistory(
            @Header("Authorization") String authorization,
            @Query("startHistoryId") String startHistoryId,
            @Query("historyTypes") String historyTypes,
            @Query("pageToken") String pageToken
    );
}
