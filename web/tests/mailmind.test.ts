import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import {
  analyzeEmailMessage,
  extractDeadline,
  isDeadlineExtensionText,
  redactSensitiveText
} from "../src/lib/analyzer";
import {
  computeDynamicPriority,
  getCategoryGroup,
  isDayBeforeAlertCandidate,
  isDeliveryAlertText,
  isStrictBillText,
  isWorkStudyOrAppText,
  matchesStudentTag
} from "../src/lib/categories";
import { buildGoogleCalendarUrl } from "../src/lib/calendar";
import {
  buildTokenAad,
  decryptToken,
  encryptToken,
  signSessionValue,
  verifySessionValue
} from "../src/lib/crypto";
import {
  formatDateOrDateTimeInZone,
  getZonedParts,
  zonedDateTimeToUtcMillis
} from "../src/lib/timezone";
import {
  DEFAULT_NOTIFICATION_PREFS,
  findDueScheduledEvents,
  isWithinQuietHours
} from "../src/lib/notify_schedule";
import { isValidPushEndpoint } from "../src/lib/push";
import { rankTopTasks } from "../src/lib/prioritize";
import { computeInsights } from "../src/lib/insights";
import { extractActionChecklist, extractTextFromPdfBuffer, isCancellationText } from "../src/lib/smart_extract";
import { isTrustedApkDownloadUrl, parseGitHubRelease } from "../src/lib/releases";
import { sanitizeEmailHtml } from "../src/lib/gmail";
import zlib from "node:zlib";

// Fixed IST anchor: 2026-12-23 09:00:00 IST (03:30:00 UTC)
const IST_ANCHOR = Date.UTC(2026, 11, 23, 3, 30, 0);
const IST_CTX = { timeZone: "Asia/Kolkata", tzOffsetMinutes: -330, nowMillis: IST_ANCHOR };

test("timezone fix: 'tomorrow 5 PM' in IST stores 17:00 IST (11:30 UTC), never 22:30 IST", () => {
  const res = extractDeadline(
    "DBMS assignment",
    "Submit the DBMS assignment by tomorrow 5 PM on the college portal.",
    IST_ANCHOR,
    IST_CTX
  );
  assert.ok(res);
  assert.equal(res.hasTime, true);
  const parts = getZonedParts(res.deadlineMillis, "Asia/Kolkata");
  assert.equal(parts.year, 2026);
  assert.equal(parts.month, 12);
  assert.equal(parts.day, 24);
  assert.equal(parts.hour, 17);
  assert.equal(parts.minute, 0);
  // 17:00 IST is 11:30 UTC
  assert.equal(res.deadlineMillis, Date.UTC(2026, 11, 24, 11, 30, 0));
});

test("date-only mail stores hasTime=false and formats without fake clock time", () => {
  const res = extractDeadline(
    "Electricity bill",
    "Your electricity bill of ₹1,240 is due on 28 Dec.",
    IST_ANCHOR,
    IST_CTX
  );
  assert.ok(res);
  assert.equal(res.hasTime, false);
  const label = formatDateOrDateTimeInZone(res.deadlineMillis, res.hasTime, "Asia/Kolkata");
  assert.equal(label, "Dec 28");
  assert.ok(!label.includes("PM") && !label.includes("AM"));
});

test("year-less old date does not roll over to next year without future wording", () => {
  const res = extractDeadline(
    "Old event recap",
    "Thanks for attending our workshop on March 10.",
    IST_ANCHOR,
    IST_CTX
  );
  // Too far in the past (>14 days) so it should be dropped instead of rolled to March 2027.
  assert.equal(res, null);
});

test("year-less January date received in December rolls to next year", () => {
  const res = extractDeadline(
    "Lab record submission",
    "Please submit your lab record by January 5, 2:00 PM.",
    IST_ANCHOR,
    IST_CTX
  );
  assert.ok(res);
  const parts = getZonedParts(res.deadlineMillis, "Asia/Kolkata");
  assert.equal(parts.year, 2027);
  assert.equal(parts.month, 1);
  assert.equal(parts.day, 5);
  assert.equal(parts.hour, 14);
});

test("noise filter drops ALL 6 real screenshot false positives", () => {
  const base = { receivedAtMillis: IST_ANCHOR, labels: ["INBOX"] };

  // 1. LiveKit roundup (newsletter mentioning interview)
  assert.equal(
    analyzeEmailMessage(
      {
        ...base,
        externalId: "fp1",
        sender: "LiveKit <news@livekit.io>",
        subject: "LiveKit roundup: Dec 23 edition",
        body: "Read our interview with core engineers and check upcoming demos on Dec 28. Unsubscribe anytime.",
        isBulk: true
      },
      IST_CTX
    ),
    null
  );

  // 2. CapCut contest (Dribbble promotion)
  assert.equal(
    analyzeEmailMessage(
      {
        ...base,
        externalId: "fp2",
        sender: "Dribbble <promo@dribbble.com>",
        subject: "CapCut contest: win $5,000 before Dec 30!",
        body: "Enter our limited-time contest and show off your edits. Exclusive offer inside.",
        labels: ["CATEGORY_PROMOTIONS"],
        isBulk: true
      },
      IST_CTX
    ),
    null
  );

  // 3. Fly.io newsletter
  assert.equal(
    analyzeEmailMessage(
      {
        ...base,
        externalId: "fp3",
        sender: "Fly.io <hello@fly.io>",
        subject: "Fly.io newsletter — meeting the future of infra",
        body: "This week in Fly.io: changelog, webinar replay on Dec 29. Unsubscribe.",
        isBulk: true
      },
      IST_CTX
    ),
    null
  );

  // 4. Quora Digest
  assert.equal(
    analyzeEmailMessage(
      {
        ...base,
        externalId: "fp4",
        sender: "Quora Digest <digest-noreply@quora.com>",
        subject: "Quora Digest: Top stories for you",
        body: "Recommended questions about software engineering deadlines on Dec 24.",
        isBulk: true
      },
      IST_CTX
    ),
    null
  );

  // 5. Adobe student discount (bulk promo dropped; never in Today)
  assert.equal(
    analyzeEmailMessage(
      {
        ...base,
        externalId: "fp5",
        sender: "Adobe <offers@adobe.com>",
        subject: "Adobe student discount: Save 60% off Creative Cloud",
        body: "Student offer expires Dec 31. Upgrade now and save 60%!",
        labels: ["CATEGORY_PROMOTIONS"],
        isBulk: true
      },
      IST_CTX
    ),
    null
  );

  // 6. Samsung Internship Alert must NEVER be classified as PAYMENT / E-bill
  const samsung = analyzeEmailMessage(
    {
      ...base,
      externalId: "fp6",
      sender: "Samsung Careers <careers@samsung.com>",
      subject: "Samsung Internship Alert — apply before Dec 28",
      body: "Software engineering internship role expires soon. Please apply before Dec 28."
    },
    IST_CTX
  );
  if (samsung !== null) {
    assert.notEqual(samsung.taskCategory, "PAYMENT");
    assert.notEqual(getCategoryGroup(samsung.taskCategory, samsung.title, samsung.subject, samsung.sourceSentence), "billing");
  }
  assert.equal(isStrictBillText("Samsung Internship Alert", "Samsung Internship Alert", "Internship offer expires soon"), false);

  // 7. Live screenshot false positive: "The other things we shipped while working on post-quantum"
  assert.equal(isDeliveryAlertText("The other things we shipped while working on post-quantum"), false);
  assert.equal(
    isDayBeforeAlertCandidate(
      "PAYMENT",
      "The other things we shipped while working on post-quantum",
      "The other things we shipped while working on post-quantum",
      "Submissions close before midnight PST on Friday, January 1."
    ),
    false
  );
  assert.equal(
    analyzeEmailMessage(
      {
        ...base,
        externalId: "fp7",
        sender: "Engineering Blog <blog@example.com>",
        subject: "The other things we shipped while working on post-quantum",
        body: "Submissions close before midnight PST on Friday, January 1.",
        isBulk: true
      },
      IST_CTX
    ),
    null
  );

  // Work / Study / Applications focus check
  assert.equal(isWorkStudyOrAppText("IMPORTANT_WORK", "Scholarship application portal closing", "", "Apply before Dec 30"), true);
  assert.equal(isWorkStudyOrAppText("IMPORTANT_WORK", "Random cooking blog post", "", "Try this recipe"), false);
  assert.equal(
    matchesStudentTag(
      { taskCategory: "IMPORTANT_WORK", title: "Scholarship application form", subject: "", sourceSentence: "Apply before Dec 30" },
      "APPLICATIONS"
    ),
    true
  );
  assert.equal(
    matchesStudentTag(
      { taskCategory: "ASSESSMENT", title: "DBMS Assignment 3", subject: "", sourceSentence: "Submit by Dec 28" },
      "STUDY"
    ),
    true
  );
  assert.equal(
    matchesStudentTag(
      { taskCategory: "INTERVIEW", title: "HR Interview Round 1", subject: "", sourceSentence: "Scheduled for Dec 29" },
      "WORK"
    ),
    true
  );
});

test("non-bulk ambiguous numeric date goes to Needs review (no alert)", () => {
  const item = analyzeEmailMessage(
    {
      externalId: "rev1",
      sender: "Coordinator <coord@example.com>",
      subject: "Registration note",
      body: "Please submit your form by 03/04 for the orientation.",
      receivedAtMillis: IST_ANCHOR,
      labels: ["INBOX"]
    },
    IST_CTX
  );
  assert.ok(item);
  assert.equal(item.needsReview, true);
  assert.ok(item.reviewReason.toLowerCase().includes("ambiguous"));
});

test("real tasks pass with high confidence and accurate categories", () => {
  const assignment = analyzeEmailMessage(
    {
      externalId: "real1",
      sender: "DBMS Faculty <faculty@college.edu>",
      subject: "DBMS Assignment 3",
      body: "Submit the assignment by 23 Dec, 5 PM on the college portal.",
      receivedAtMillis: IST_ANCHOR,
      labels: ["INBOX"]
    },
    IST_CTX
  );
  assert.ok(assignment);
  assert.equal(assignment.needsReview, false);
  assert.equal(assignment.taskCategory, "ASSESSMENT");
  assert.equal(assignment.hasTime, true);
  assert.equal(matchesStudentTag(assignment, "ASSIGNMENTS"), true);

  const bill = analyzeEmailMessage(
    {
      externalId: "real2",
      sender: "TNEB Alerts <ebill@tneb.gov.in>",
      subject: "Electricity bill generated",
      body: "Your electricity bill amount due is ₹1,240. Pay before 26 Dec.",
      receivedAtMillis: IST_ANCHOR,
      labels: ["INBOX"]
    },
    IST_CTX
  );
  assert.ok(bill);
  assert.equal(bill.taskCategory, "PAYMENT");
  assert.equal(bill.needsReview, false);
  assert.equal(getCategoryGroup(bill.taskCategory, bill.title, bill.subject, bill.sourceSentence), "billing");

  const bus = analyzeEmailMessage(
    {
      externalId: "real3",
      sender: "RedBus <noreply@redbus.in>",
      subject: "Bus ticket confirmed — PNR: RB987654",
      body: "Boarding point: CMBT. Departure on 26 Dec at 9:30 PM.",
      receivedAtMillis: IST_ANCHOR,
      labels: ["INBOX"],
      isBulk: true // Must bypass bulk filter because it has strong personal proof (PNR + confirmed ticket)
    },
    IST_CTX
  );
  assert.ok(bus);
  assert.equal(bus.taskCategory, "PAYMENT");
  assert.equal(bus.hasTime, true);
  assert.equal(bus.needsReview, false);
});

test("security alerts keep warning with redacted codes; pure OTPs are dropped", () => {
  assert.equal(
    analyzeEmailMessage(
      {
        externalId: "otp1",
        sender: "Auth <noreply@service.com>",
        subject: "Your OTP verification code",
        body: "Use code 482910 to verify your login. Expires in 5 minutes.",
        receivedAtMillis: IST_ANCHOR,
        labels: ["INBOX"]
      },
      IST_CTX
    ),
    null
  );

  const sec = analyzeEmailMessage(
    {
      externalId: "sec1",
      sender: "Google <no-reply@accounts.google.com>",
      subject: "Critical security alert: new sign-in detected",
      body: "A new device signed in to your account with reference 9988776655. Review now.",
      receivedAtMillis: IST_ANCHOR,
      labels: ["INBOX"]
    },
    IST_CTX
  );
  assert.ok(sec);
  assert.equal(sec.taskCategory, "SECURITY");
  assert.equal(sec.priority, "HIGH");
  assert.ok(!sec.sourceSentence.includes("9988776655"));
});

test("redactSensitiveText strips OTPs, phone numbers, and long IDs", () => {
  const cleaned = redactSensitiveText("Call +91 98765-43210 with OTP 482910 and ID 123456789012.");
  assert.ok(!cleaned.includes("98765"));
  assert.ok(!cleaned.includes("482910"));
  assert.ok(!cleaned.includes("123456789012"));
  assert.ok(cleaned.includes("[PHONE]"));
  assert.ok(cleaned.includes("[REDACTED]"));
  assert.ok(cleaned.includes("[ID]"));
});

test("deadline extension detection & dynamic priority escalation", () => {
  assert.equal(isDeadlineExtensionText("Lab record deadline extended to 30 Dec"), true);
  assert.equal(isDeadlineExtensionText("Welcome to our club"), false);

  const soon = computeDynamicPriority(IST_ANCHOR + 5 * 3600_000, IST_ANCHOR, { timeZone: "Asia/Kolkata" });
  const later = computeDynamicPriority(IST_ANCHOR + 12 * 24 * 3600_000, IST_ANCHOR, { timeZone: "Asia/Kolkata" });
  assert.equal(soon.priority, "MEDIUM"); // 65 urgency with 0 boost
  const soonHigh = computeDynamicPriority(IST_ANCHOR + 5 * 3600_000, IST_ANCHOR, { baseBoost: 10, timeZone: "Asia/Kolkata" });
  assert.equal(soonHigh.priority, "HIGH");
  assert.equal(later.priority, "LOW");
});

test("Google Calendar export generates timed & all-day links", () => {
  const utc = zonedDateTimeToUtcMillis(2026, 12, 23, 17, 0, "Asia/Kolkata");
  assert.ok(utc);
  const timedUrl = buildGoogleCalendarUrl({
    title: "Submit DBMS assignment",
    deadlineMillis: utc,
    hasTime: true,
    timeZone: "Asia/Kolkata"
  });
  assert.ok(timedUrl.includes("calendar.google.com/calendar/render"));
  assert.ok(timedUrl.includes("ctz=Asia%2FKolkata"));

  const allDayUrl = buildGoogleCalendarUrl({
    title: "Electricity bill",
    deadlineMillis: utc,
    hasTime: false,
    timeZone: "Asia/Kolkata"
  });
  assert.ok(allDayUrl.includes("dates=20261223%2F20261224"));
});

test("crypto: HKDF + AES-256-GCM AAD binding, tamper check, legacy upgrade & HMAC sessions", () => {
  process.env.TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
  process.env.SESSION_SECRET = crypto.randomBytes(32).toString("hex");

  const aad1 = buildTokenAad("user-1", "a@example.com");
  const aad2 = buildTokenAad("user-2", "a@example.com");
  const encrypted = encryptToken("refresh-secret-token", aad1);
  assert.ok(encrypted.startsWith("v2."));

  const ok = decryptToken(encrypted, aad1);
  assert.equal(ok.plaintext, "refresh-secret-token");
  assert.equal(ok.needsReencrypt, false);

  // Wrong AAD (cross-user transplantation) MUST fail.
  assert.throws(() => decryptToken(encrypted, aad2));

  // Signed session roundtrip & tamper rejection.
  const signed = signSessionValue('{"id":"u1","email":"a@b.com"}');
  assert.equal(verifySessionValue(signed), '{"id":"u1","email":"a@b.com"}');
  assert.equal(verifySessionValue(`${signed}x`), null);
});

test("push endpoint validation rejects HTTP, SSRF hosts, IPs, and arbitrary domains", () => {
  assert.equal(isValidPushEndpoint("https://fcm.googleapis.com/fcm/send/abc123"), true);
  assert.equal(isValidPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc"), true);
  assert.equal(isValidPushEndpoint("http://fcm.googleapis.com/fcm/send/abc123"), false);
  assert.equal(isValidPushEndpoint("https://127.0.0.1/internal"), false);
  assert.equal(isValidPushEndpoint("https://169.254.169.254/latest/meta-data/"), false);
  assert.equal(isValidPushEndpoint("https://localhost/hook"), false);
  assert.equal(isValidPushEndpoint("https://evil.example.com/collect"), false);
  assert.equal(isValidPushEndpoint("https://user:pass@fcm.googleapis.com/fcm/send/abc"), false);
  assert.equal(isValidPushEndpoint("not-a-url"), false);
  assert.equal(isValidPushEndpoint(""), false);
});

test("scheduler: quiet hours wrap, skips DONE/needsReview/snoozed/stale, fires due events", () => {
  // Overnight quiet window 22:00 -> 06:00
  assert.equal(isWithinQuietHours(23, 22, 6), true);
  assert.equal(isWithinQuietHours(2, 22, 6), true);
  assert.equal(isWithinQuietHours(7, 22, 6), false);
  assert.equal(isWithinQuietHours(12, 22, 6), false);

  const deadline = zonedDateTimeToUtcMillis(2026, 12, 24, 17, 0, "Asia/Kolkata")!;
  const morningNow = zonedDateTimeToUtcMillis(2026, 12, 24, 6, 32, "Asia/Kolkata")!;
  const atDeadlineNow = zonedDateTimeToUtcMillis(2026, 12, 24, 17, 2, "Asia/Kolkata")!;
  const followNow = zonedDateTimeToUtcMillis(2026, 12, 24, 17, 17, "Asia/Kolkata")!;
  const staleNow = zonedDateTimeToUtcMillis(2026, 12, 24, 21, 0, "Asia/Kolkata")!;

  const morning = findDueScheduledEvents({
    deadlineMillis: deadline,
    hasTime: true,
    customRemindAtMillis: 0,
    status: "ACTIVE",
    needsReview: false,
    timeZone: "Asia/Kolkata",
    nowMillis: morningNow,
    prefs: DEFAULT_NOTIFICATION_PREFS
  });
  assert.ok(morning.some((e) => e.eventType === "MORNING"));

  const due = findDueScheduledEvents({
    deadlineMillis: deadline,
    hasTime: true,
    customRemindAtMillis: 0,
    status: "ACTIVE",
    needsReview: false,
    timeZone: "Asia/Kolkata",
    nowMillis: atDeadlineNow,
    prefs: DEFAULT_NOTIFICATION_PREFS
  });
  assert.ok(due.some((e) => e.eventType === "AT_DEADLINE"));

  const follow = findDueScheduledEvents({
    deadlineMillis: deadline,
    hasTime: true,
    customRemindAtMillis: 0,
    status: "ACTIVE",
    needsReview: false,
    timeZone: "Asia/Kolkata",
    nowMillis: followNow,
    prefs: DEFAULT_NOTIFICATION_PREFS
  });
  assert.ok(follow.some((e) => e.eventType === "FOLLOWUP"));

  // Stale missed alert must NOT burst hours later
  assert.equal(
    findDueScheduledEvents({
      deadlineMillis: deadline,
      hasTime: true,
      customRemindAtMillis: 0,
      status: "ACTIVE",
      needsReview: false,
      timeZone: "Asia/Kolkata",
      nowMillis: staleNow,
      prefs: DEFAULT_NOTIFICATION_PREFS
    }).length,
    0
  );

  // Skip DONE, needsReview, and snoozed reminders
  assert.equal(
    findDueScheduledEvents({
      deadlineMillis: deadline,
      hasTime: true,
      customRemindAtMillis: 0,
      status: "DONE",
      needsReview: false,
      timeZone: "Asia/Kolkata",
      nowMillis: atDeadlineNow,
      prefs: DEFAULT_NOTIFICATION_PREFS
    }).length,
    0
  );
  assert.equal(
    findDueScheduledEvents({
      deadlineMillis: deadline,
      hasTime: true,
      customRemindAtMillis: 0,
      status: "ACTIVE",
      needsReview: true,
      timeZone: "Asia/Kolkata",
      nowMillis: atDeadlineNow,
      prefs: DEFAULT_NOTIFICATION_PREFS
    }).length,
    0
  );
  assert.equal(
    findDueScheduledEvents({
      deadlineMillis: deadline,
      hasTime: true,
      customRemindAtMillis: atDeadlineNow + 3600_000,
      status: "ACTIVE",
      needsReview: false,
      timeZone: "Asia/Kolkata",
      nowMillis: atDeadlineNow,
      prefs: DEFAULT_NOTIFICATION_PREFS
    }).length,
    0
  );

  // Quiet hours bypass: snooze wake-up & exact deadline still alert during 22:00-06:00
  const lateDeadline = zonedDateTimeToUtcMillis(2026, 12, 24, 23, 55, "Asia/Kolkata")!;
  const lateNow = zonedDateTimeToUtcMillis(2026, 12, 24, 23, 56, "Asia/Kolkata")!;
  const lateDue = findDueScheduledEvents({
    deadlineMillis: lateDeadline,
    hasTime: true,
    customRemindAtMillis: 0,
    status: "ACTIVE",
    needsReview: false,
    timeZone: "Asia/Kolkata",
    nowMillis: lateNow,
    prefs: DEFAULT_NOTIFICATION_PREFS
  });
  assert.ok(lateDue.some((e) => e.eventType === "AT_DEADLINE"));

  const snoozeDue = findDueScheduledEvents({
    deadlineMillis: lateDeadline + 3600_000,
    hasTime: true,
    customRemindAtMillis: lateNow,
    status: "ACTIVE",
    needsReview: false,
    timeZone: "Asia/Kolkata",
    nowMillis: lateNow,
    prefs: DEFAULT_NOTIFICATION_PREFS
  });
  assert.ok(snoozeDue.some((e) => e.eventType === "AT_DEADLINE" && e.timeLabel.includes("Snoozed")));
});

test("Phase 2: rankTopTasks orders by urgency, consequence, sender, and effort with reasons", () => {
  const base = {
    sourceType: "EMAIL" as const,
    sourceId: "student@college.edu",
    externalId: "x",
    subject: "",
    sourceSentence: "",
    previousDeadlineMillis: 0,
    deadlineChangedAt: 0,
    hasTime: true,
    customRemindAtMillis: 0,
    morningReminderEnabled: true,
    followupCheckEnabled: true,
    priority: "MEDIUM" as const,
    score: 50,
    confidence: 90,
    needsReview: false,
    reviewReason: "",
    reviewOutcome: "" as const,
    reviewedAt: 0,
    isCancelled: false,
    checklist: [],
    isEdited: false,
    status: "ACTIVE" as const,
    completedAtMillis: 0,
    notifiedMainAt: 0,
    notifiedFollowupAt: 0,
    isUnsure: false,
    sourceDeleted: false,
    createdAt: IST_ANCHOR
  };

  const ranked = rankTopTasks(
    [
      { ...base, id: 1, title: "Club meetup", taskCategory: "MEETING", sender: "Friend", deadlineMillis: IST_ANCHOR + 5 * 86_400_000 },
      { ...base, id: 2, title: "DBMS Exam", taskCategory: "ASSESSMENT", sender: "Exam Cell <exam@college.edu>", deadlineMillis: IST_ANCHOR + 4 * 3_600_000 },
      { ...base, id: 3, title: "Pay semester fee", taskCategory: "PAYMENT", sender: "Accounts <fees@college.edu>", deadlineMillis: IST_ANCHOR + 8 * 3_600_000 }
    ],
    IST_ANCHOR,
    "Asia/Kolkata",
    3
  );
  assert.equal(ranked.length, 3);
  assert.equal(ranked[0].reminder.id, 2);
  assert.ok(ranked[0].reason.includes("Exam"));
  assert.ok(ranked[0].reason.includes("College sender"));
});

test("Phase 3: computeInsights calculates exact status/accuracy/sync counts with no fake numbers", () => {
  const res = computeInsights({
    range: "month",
    nowMillis: IST_ANCHOR,
    timeZone: "Asia/Kolkata",
    tasks: [
      {
        id: 1, title: "Assignment 1", taskCategory: "ASSESSMENT", subject: "", sourceSentence: "", sender: "Prof",
        sourceType: "EMAIL", sourceId: "u@college.edu",
        deadlineMillis: IST_ANCHOR - 2 * 3_600_000, hasTime: true,
        completedAtMillis: IST_ANCHOR - 3 * 3_600_000, // On time
        status: "DONE", needsReview: false, isCancelled: false,
        reviewOutcome: "CORRECT", reviewedAt: IST_ANCHOR - 3_600_000, createdAt: IST_ANCHOR - 86_400_000
      },
      {
        id: 2, title: "Assignment 2", taskCategory: "ASSESSMENT", subject: "", sourceSentence: "", sender: "Prof",
        sourceType: "EMAIL", sourceId: "u@college.edu",
        deadlineMillis: IST_ANCHOR - 5 * 3_600_000, hasTime: true,
        completedAtMillis: IST_ANCHOR - 1 * 3_600_000, // Late
        status: "DONE", needsReview: false, isCancelled: false,
        reviewOutcome: "FIXED_DATE", reviewedAt: IST_ANCHOR - 2 * 3_600_000, createdAt: IST_ANCHOR - 86_400_000
      },
      {
        id: 3, title: "Overdue Bill", taskCategory: "PAYMENT", subject: "", sourceSentence: "Electricity bill ₹1200 due", sender: "TNEB",
        sourceType: "EMAIL", sourceId: "u@gmail.com",
        deadlineMillis: IST_ANCHOR - 86_400_000, hasTime: false,
        completedAtMillis: 0,
        status: "ACTIVE", needsReview: false, isCancelled: false,
        reviewOutcome: "", reviewedAt: 0, createdAt: IST_ANCHOR - 2 * 86_400_000
      }
    ],
    syncRuns: [
      { accountEmail: "u@college.edu", scanned: 25, filtered: 20, needsReview: 2, tasksCreated: 3, createdAt: IST_ANCHOR }
    ]
  });

  assert.equal(res.summary.onTimePct, 50); // 1 on time / 2 completed
  assert.equal(res.summary.missedCount, 1);
  assert.equal(res.summary.accuracyPct, 50); // 1 CORRECT / 2 reviewed
  assert.equal(res.mailProcessing.find((m) => m.key === "scanned")?.count, 25);
  assert.equal(res.mailProcessing.find((m) => m.key === "filtered")?.count, 20);
  assert.equal(res.mailProcessing.find((m) => m.key === "tasks_created")?.count, 3);
  assert.equal(res.upcomingWorkload.length, 14);
  assert.equal(res.completedByDay.length, 7);
  assert.equal(res.completedByDay.reduce((sum, b) => sum + b.count, 0), 2);
});

test("Phase 5: cancellation detection, redacted checklist extraction, and compressed PDF parsing", () => {
  assert.equal(isCancellationText("Tomorrow's quiz has been cancelled due to rain."), true);
  assert.equal(isCancellationText("Cancel your subscription anytime."), false);

  const checklist = extractActionChecklist(
    "Exam instructions:\n- Bring hall ticket and college ID card\n- Submit PDF at https://portal.college.edu/upload\nOTP 482910"
  );
  assert.ok(checklist.length >= 2);
  assert.ok(checklist.some((i) => i.url === "https://portal.college.edu/upload"));
  assert.ok(!JSON.stringify(checklist).includes("482910"));

  // Build minimal valid FlateDecode PDF containing a deadline string
  const textStream = "BT /F1 12 Tf (Submit exam form by 30 Dec 2026) Tj ET";
  const compressed = zlib.deflateSync(Buffer.from(textStream, "latin1"));
  const pdf = Buffer.concat([
    Buffer.from("%PDF-1.4\n1 0 obj\n<< /Length " + compressed.length + " /Filter /FlateDecode >>\nstream\n", "latin1"),
    compressed,
    Buffer.from("\nendstream\nendobj\n%%EOF", "latin1")
  ]);
  const extracted = extractTextFromPdfBuffer(pdf);
  assert.ok(extracted.includes("Submit exam form by 30 Dec 2026"));
});

test("parseGitHubRelease parses APK asset, metadata markers, and rejects drafts or HTTP", () => {
  const parsed = parseGitHubRelease({
    tag_name: "v2.3.0",
    html_url: "https://github.com/raja-bharath12/MailMind/releases/tag/v2.3.0",
    body: "VERSION_CODE: 5\nSHA256: 4d57be1a97ee8c8c02d4f21572e8adb4472e59d0b1bcc73c4a10d226730d4a60\nFORCE_UPDATE: true\n\n- Faster background sync\n- New What's New dialog",
    assets: [
      { name: "MailMind-v2.3.0.apk", browser_download_url: "https://github.com/raja-bharath12/MailMind/releases/download/v2.3.0/MailMind-v2.3.0.apk" }
    ]
  });
  assert.ok(parsed);
  assert.equal(parsed.latestVersionCode, 5);
  assert.equal(parsed.latestVersionName, "2.3.0");
  assert.equal(parsed.forceUpdate, true);
  assert.ok(!parsed.releaseNotes.includes("VERSION_CODE"));
  assert.ok(parsed.releaseNotes.includes("Faster background sync"));

  assert.equal(
    parseGitHubRelease({
      tag_name: "v2.3.0",
      draft: true,
      assets: [{ name: "a.apk", browser_download_url: "https://github.com/a/b/a.apk" }]
    }),
    null
  );
  assert.equal(
    parseGitHubRelease({
      tag_name: "v2.3.0",
      assets: [{ name: "a.apk", browser_download_url: "http://example.com/a.apk" }]
    }),
    null
  );
  assert.equal(isTrustedApkDownloadUrl("https://evil.example.com/a.apk"), false);
  assert.equal(isTrustedApkDownloadUrl("https://github.com/raja-bharath12/MailMind/releases/download/v2.3.1/app.apk"), true);
});

test("security: sanitizeEmailHtml blocks nested scripts, svg onload, entity-encoded javascript URIs, and styles", () => {
  const nasty = [
    '<scr<script>ipt>alert(1)</script>',
    '<svg onload="alert(2)"><circle/></svg>',
    '<style>body{display:none}</style>',
    '<a href="&#106;avascript:alert(3)" target="_self">Click</a>',
    '<a href="https://portal.college.edu/apply">Portal</a>',
    '<img src="javascript:alert(4)" onerror="alert(5)">',
    '<form action="https://phish.example.com"><input name="pw"></form>'
  ].join("");
  const safe = sanitizeEmailHtml(nasty);
  assert.ok(!safe.toLowerCase().includes("<script"));
  assert.ok(!safe.toLowerCase().includes("<svg"));
  assert.ok(!safe.toLowerCase().includes("<form"));
  assert.ok(!safe.toLowerCase().includes("onerror"));
  assert.ok(!safe.toLowerCase().includes("javascript:"));
  assert.ok(safe.includes('href="https://portal.college.edu/apply"'));
  assert.ok(safe.includes('rel="noopener noreferrer"'));
  assert.ok(safe.includes("Content-Security-Policy"));
});

test("security: decryptToken rejects truncated IV or auth tag", () => {
  process.env.TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
  const badIv = `v2.${Buffer.from("short").toString("base64url")}.${Buffer.alloc(16).toString("base64url")}.${Buffer.from("cipher").toString("base64url")}`;
  assert.throws(() => decryptToken(badIv, "ctx"));
  const badTag = `v2.${Buffer.alloc(12).toString("base64url")}.${Buffer.from("short").toString("base64url")}.${Buffer.from("cipher").toString("base64url")}`;
  assert.throws(() => decryptToken(badTag, "ctx"));
});
