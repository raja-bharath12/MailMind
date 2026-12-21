package com.example.mailmind.analysis;

import com.example.mailmind.work.ReminderScheduler;

import org.junit.Test;

import java.time.Instant;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

public class TaskTypeClassifierTest {

    @Test
    public void classify_detectsAssessmentInterviewPaymentMeetingAndFallback() {
        assertEquals(TaskTypeClassifier.CAT_ASSESSMENT,
                TaskTypeClassifier.classify("Android Architecture Quiz", "Submit before 5 PM"));
        assertEquals(TaskTypeClassifier.CAT_INTERVIEW,
                TaskTypeClassifier.classify("HR Round Interview Invitation", "Join call at 3 PM"));
        assertEquals(TaskTypeClassifier.CAT_PAYMENT,
                TaskTypeClassifier.classify("Semester Tuition Fee Due", "Invoice attached"));
        assertEquals(TaskTypeClassifier.CAT_MEETING,
                TaskTypeClassifier.classify("Project Standup Meeting", "Zoom link"));
        assertEquals(TaskTypeClassifier.CAT_IMPORTANT_WORK,
                TaskTypeClassifier.classify("Hostel ID card verification", "Visit admin office"));
    }

    @Test
    public void messages_includeTaskNameAndCategory() {
        String morning = TaskTypeClassifier.buildMorningMessage(
                TaskTypeClassifier.CAT_ASSESSMENT,
                "DBMS Assessment 2",
                "Today, 5:00 PM"
        );
        assertTrue(morning.contains("Good morning"));
        assertTrue(morning.contains("Assessment"));
        assertTrue(morning.contains("DBMS Assessment 2"));

        String followup = TaskTypeClassifier.buildCompletionCheckQuestion(
                TaskTypeClassifier.CAT_INTERVIEW,
                "Backend Intern Interview"
        );
        assertTrue(followup.contains("interview"));
        assertTrue(followup.contains("Backend Intern Interview"));
    }

    @Test
    public void computeMorning630Millis_returns630AmOnDeadlineDay() {
        ZoneId zone = ZoneId.of("Asia/Kolkata");
        long deadline = ZonedDateTime.of(2026, 12, 22, 17, 0, 0, 0, zone).toInstant().toEpochMilli();
        long morning = ReminderScheduler.computeMorning630Millis(deadline, zone);
        ZonedDateTime result = Instant.ofEpochMilli(morning).atZone(zone);
        assertEquals(2026, result.getYear());
        assertEquals(12, result.getMonthValue());
        assertEquals(22, result.getDayOfMonth());
        assertEquals(LocalTime.of(6, 30), result.toLocalTime());
    }
}
