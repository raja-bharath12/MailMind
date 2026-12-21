# MailMind R8 / ProGuard rules

# Gson DTOs for Gmail REST API
-keepattributes Signature, *Annotation*, EnclosingMethod, InnerClasses
-keepclassmembers class com.example.mailmind.data.gmail.GmailModels$* {
    <fields>;
}

# Retrofit service interface methods and annotations
-keep,allowobfuscation,allowshrinking interface com.example.mailmind.data.gmail.GmailApiService
-keepclassmembers interface com.example.mailmind.data.gmail.GmailApiService {
    *;
}

# Room entities and enums used in TypeConverters
-keep class com.example.mailmind.data.db.ReminderItem { *; }
-keep class com.example.mailmind.data.db.ReminderItem$Status { *; }
-keep class com.example.mailmind.data.db.NotificationEntry { *; }
-keep class com.example.mailmind.analysis.PriorityScorer$Priority { *; }

# Natty natural-language date parser + ANTLR / iCal4j transitive dependencies
-keep class com.joestelmach.natty.** { *; }
-keep class org.antlr.runtime.** { *; }
-keep class net.fortuna.ical4j.** { *; }
-dontwarn com.joestelmach.natty.**
-dontwarn org.antlr.**
-dontwarn net.fortuna.ical4j.**
-dontwarn org.apache.commons.**
-dontwarn javax.naming.**
-dontwarn javax.xml.stream.**
-dontwarn java.awt.**
-dontwarn javax.swing.**
-dontwarn org.slf4j.**
-dontwarn org.joda.**
-dontwarn org.codehaus.groovy.**
-dontwarn groovy.**
-dontwarn edu.emory.**
