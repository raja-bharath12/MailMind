import { NextRequest } from "next/server";
import {
  classifyTaskCategory,
  isPromoOrNewsletter
} from "@/lib/analyzer";
import { authenticateRequest } from "@/lib/auth";
import {
  isBusBookingAlertText,
  isDeliveryAlertText,
  isSecurityAlertText,
  isStrictBillText,
  isWorkStudyOrAppText
} from "@/lib/categories";
import { ensureSchemaUpgrades, getSql } from "@/lib/db";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";

export const runtime = "nodejs";

/**
 * Instantly re-evaluates existing stored ACTIVE, unedited EMAIL reminders
 * against the latest Work / Study / Application & strict noise rules
 * without spending Gmail API quota.
 */
export async function POST(request: NextRequest) {
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }
  const rl = checkRateLimit("reminders_cleanup", user.id, 10, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  await ensureSchemaUpgrades();
  const sql = getSql();
  const rows = (await sql`
    SELECT id, title, subject, source_sentence, sender, task_category, needs_review
    FROM reminders
    WHERE user_id = ${user.id}
      AND status = 'ACTIVE'
      AND source_type = 'EMAIL'
      AND COALESCE(is_edited, FALSE) = FALSE
  `) as Array<{
    id: number;
    title: string;
    subject: string;
    source_sentence: string;
    sender: string;
    task_category: string;
    needs_review: boolean;
  }>;

  let dismissed = 0;
  let movedToReview = 0;
  let reclassified = 0;
  let kept = 0;

  for (const r of rows) {
    const id = Number(r.id);
    const subject = String(r.subject || r.title || "");
    const sentence = String(r.source_sentence || "");
    const isSecurity = isSecurityAlertText(String(r.task_category), r.title, subject, sentence);
    if (isSecurity) {
      kept++;
      continue;
    }

    const noise = isPromoOrNewsletter({ subject, body: sentence, labels: [] });
    const nextCategory = classifyTaskCategory(subject, sentence);
    const isWorkStudyApp = isWorkStudyOrAppText(nextCategory, r.title, subject, sentence);
    const isStrictBillOrTravel =
      isStrictBillText(r.title, subject, sentence) ||
      isDeliveryAlertText(r.title, subject, sentence) ||
      isBusBookingAlertText(r.title, subject, sentence);

    if (noise.isBulkOrPromo && !isStrictBillOrTravel) {
      await sql`DELETE FROM notifications WHERE reminder_id = ${id} AND user_id = ${user.id}`;
      await sql`
        UPDATE reminders
        SET status = 'DISMISSED', needs_review = FALSE
        WHERE id = ${id} AND user_id = ${user.id}
      `;
      dismissed++;
      continue;
    }

    if (!isWorkStudyApp && !isStrictBillOrTravel) {
      await sql`
        UPDATE reminders
        SET needs_review = TRUE,
            task_category = ${nextCategory},
            review_reason = 'Not clearly work, study, or application related.'
        WHERE id = ${id} AND user_id = ${user.id}
      `;
      movedToReview++;
      continue;
    }

    if (nextCategory !== r.task_category) {
      await sql`
        UPDATE reminders
        SET task_category = ${nextCategory}
        WHERE id = ${id} AND user_id = ${user.id}
      `;
      reclassified++;
    } else {
      kept++;
    }
  }

  return jsonNoStore({ ok: true, checked: rows.length, dismissed, movedToReview, reclassified, kept });
}
