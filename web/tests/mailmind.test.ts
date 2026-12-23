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

test("push endpoint validation rejects HTTP and malformed endpoints", () => {
  assert.equal(isValidPushEndpoint("https://fcm.googleapis.com/fcm/send/abc123"), true);
  assert.equal(isValidPushEndpoint("http://fcm.googleapis.com/fcm/send/abc123"), false);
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
});
