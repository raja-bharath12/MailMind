package com.example.mailmind.update;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

public class AppUpdateCheckerTest {

    @Test
    public void parsesNewerHttpsRelease() {
        String json = "{\"version\":\"1.1.0\",\"buildId\":\"abc123\",\"android\":{"
                + "\"latestVersionCode\":2,\"latestVersionName\":\"1.1.0\","
                + "\"downloadUrl\":\"https://github.com/raja-bharath12/MailMind/releases/download/v1.1.0/mailmind-1.1.0.apk\","
                + "\"releaseNotes\":\"Faster sync\",\"forceUpdate\":false}}";
        AppUpdateChecker.UpdateInfo info = AppUpdateChecker.parseUpdateInfo(json, 1);
        assertNotNull(info);
        assertEquals(2, info.versionCode);
        assertEquals("1.1.0", info.versionName);
        assertEquals("Faster sync", info.releaseNotes);
        assertFalse(info.forceUpdate);
    }

    @Test
    public void rejectsSameOrOlderVersionInsecureHttpAndUntrustedHosts() {
        String sameVersion = "{\"android\":{\"latestVersionCode\":1,\"downloadUrl\":\"https://github.com/raja-bharath12/MailMind/releases/download/v1/a.apk\"}}";
        assertNull(AppUpdateChecker.parseUpdateInfo(sameVersion, 1));

        String httpUrl = "{\"android\":{\"latestVersionCode\":5,\"downloadUrl\":\"http://github.com/raja-bharath12/MailMind/releases/download/v5/a.apk\"}}";
        assertNull(AppUpdateChecker.parseUpdateInfo(httpUrl, 1));

        String untrustedHost = "{\"android\":{\"latestVersionCode\":5,\"downloadUrl\":\"https://evil.example.com/a.apk\"}}";
        assertNull(AppUpdateChecker.parseUpdateInfo(untrustedHost, 1));

        String userInfoTrick = "{\"android\":{\"latestVersionCode\":5,\"downloadUrl\":\"https://user@github.com/raja-bharath12/MailMind/releases/download/v5/a.apk\"}}";
        assertNull(AppUpdateChecker.parseUpdateInfo(userInfoTrick, 1));
    }

    @Test
    public void verifiesSha256ChecksumWhenProvided() throws Exception {
        File tmp = File.createTempFile("mm-upd", ".apk");
        try {
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write("mailmind".getBytes(StandardCharsets.UTF_8));
            }
            // SHA-256 of "mailmind"
            assertTrue(AppUpdateChecker.verifySha256(
                    tmp,
                    "4d57be1a97ee8c8c02d4f21572e8adb4472e59d0b1bcc73c4a10d226730d4a60"
            ));
            assertFalse(AppUpdateChecker.verifySha256(
                    tmp,
                    "0000000000000000000000000000000000000000000000000000000000000000"
            ));
            assertTrue(AppUpdateChecker.verifySha256(tmp, ""));
        } finally {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
        }
    }

    @Test
    public void formatsDownloadSizesHumanReadably() {
        assertEquals("512 B", AppUpdateChecker.formatBytes(512L));
        assertEquals("2.0 KB", AppUpdateChecker.formatBytes(2048L));
        assertEquals("11.0 MB", AppUpdateChecker.formatBytes(11L * 1024L * 1024L));
    }
}
