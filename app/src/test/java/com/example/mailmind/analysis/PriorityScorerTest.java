package com.example.mailmind.analysis;

import com.example.mailmind.analysis.PriorityScorer.Priority;

import org.junit.Test;

import static org.junit.Assert.assertEquals;

public class PriorityScorerTest {

    private static final long HOUR_MS = 3_600_000L;
    private static final long DAY_MS = 24L * HOUR_MS;

    @Test
    public void computeDeadlineScore_matchesSpecBuckets() {
        long now = 1_000_000_000L;
        assertEquals(50, PriorityScorer.computeDeadlineScore(now - HOUR_MS, now));
        assertEquals(50, PriorityScorer.computeDeadlineScore(now + 12L * HOUR_MS, now));
        assertEquals(35, PriorityScorer.computeDeadlineScore(now + 2L * DAY_MS, now));
        assertEquals(20, PriorityScorer.computeDeadlineScore(now + 5L * DAY_MS, now));
        assertEquals(5, PriorityScorer.computeDeadlineScore(now + 14L * DAY_MS, now));
    }

    @Test
    public void score_computesPriorityLevelsAndClamps() {
        long now = 1_000_000_000L;
        PriorityScorer.ScoreResult high = PriorityScorer.score(now + 4L * HOUR_MS, now, 40, 30, 0);
        assertEquals(100, high.score);
        assertEquals(Priority.HIGH, high.priority);

        PriorityScorer.ScoreResult medium = PriorityScorer.score(now + 2L * DAY_MS, now, 10, 10, 0);
        assertEquals(55, medium.score);
        assertEquals(Priority.MEDIUM, medium.priority);

        PriorityScorer.ScoreResult weighted = PriorityScorer.score(now + 5L * DAY_MS, now, 10, 10, 10);
        assertEquals(50, weighted.score);
        assertEquals(Priority.MEDIUM, weighted.priority);

        PriorityScorer.ScoreResult low = PriorityScorer.score(now + 12L * DAY_MS, now, 0, 10, 0);
        assertEquals(15, low.score);
        assertEquals(Priority.LOW, low.priority);
    }
}
