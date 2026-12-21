import { NextRequest } from "next/server";
import { redactPotentialOtps } from "@/lib/analyzer";
import { authenticateRequest } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rateLimit";
import { jsonNoStore, verifySameOriginCsrf } from "@/lib/security";

function isAiTriageConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim());
}

// Optional Layer-2 server-side AI triage. Never exposes API keys to clients, never sends full bodies or OTPs.
export async function POST(request: NextRequest) {
  if (!verifySameOriginCsrf(request)) {
    return jsonNoStore({ error: "Forbidden" }, { status: 403 });
  }
  const user = await authenticateRequest(request);
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, { status: 401 });
  }
  const rl = checkRateLimit("ai_triage", user.id, 15, 60_000);
  if (!rl.allowed) {
    const res = jsonNoStore({ error: "Rate limit exceeded" }, { status: 429 });
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }

  if (!isAiTriageConfigured()) {
    return jsonNoStore({ enabled: false, fallback: "rules" });
  }

  let body: { sender?: string; subject?: string; snippet?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonNoStore({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const safeSender = redactPotentialOtps(String(body.sender ?? "").slice(0, 120));
  const safeSubject = redactPotentialOtps(String(body.subject ?? "").slice(0, 160));
  const safeSnippet = redactPotentialOtps(String(body.snippet ?? "").slice(0, 300));
  if (!safeSubject && !safeSnippet) {
    return jsonNoStore({ error: "subject or snippet required" }, { status: 400 });
  }

  const prompt = [
    "Classify this email strictly as JSON with keys:",
    '{"is_actionable":boolean,"category":"WORK|BILLING|SECURITY|OTHER|NOISE","importance":0-100,"action_summary":"max 12 words","deadline_iso":string|null}',
    `Sender: ${safeSender}`,
    `Subject: ${safeSubject}`,
    `Snippet: ${safeSnippet}`
  ].join("\n");

  try {
    const geminiKey = process.env.GEMINI_API_KEY?.trim();
    if (geminiKey) {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: "application/json", temperature: 0 }
          }),
          cache: "no-store"
        }
      );
      if (!res.ok) return jsonNoStore({ enabled: true, fallback: "rules" });
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const raw = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
      return jsonNoStore({ enabled: true, result: JSON.parse(raw) });
    }

    const openAiKey = process.env.OPENAI_API_KEY?.trim();
    if (openAiKey) {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${openAiKey}`
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          temperature: 0,
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: prompt }]
        }),
        cache: "no-store"
      });
      if (!res.ok) return jsonNoStore({ enabled: true, fallback: "rules" });
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const raw = data.choices?.[0]?.message?.content ?? "{}";
      return jsonNoStore({ enabled: true, result: JSON.parse(raw) });
    }
    return jsonNoStore({ enabled: false, fallback: "rules" });
  } catch {
    return jsonNoStore({ enabled: true, fallback: "rules" });
  }
}
