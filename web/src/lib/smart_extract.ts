import zlib from "node:zlib";
import { redactSensitiveText } from "./analyzer";
import type { ChecklistItem } from "./types";

const CANCEL_PATTERN =
  /\b(has been cancelled|has been canceled|is cancelled|is canceled|stand(?:s)? cancelled|stand(?:s)? canceled|event cancelled|event canceled|exam cancelled|exam canceled|interview cancelled|interview canceled|meeting cancelled|meeting canceled|class cancelled|class canceled|called off|no longer required|withdrawn|cancelled for today|canceled for today)\b/i;

const NEGATIVE_CANCEL_GUARD =
  /\b(cancel anytime|cancel your subscription|cancellation policy|free cancellation|unsubscribe)\b/i;

const DOC_REQUIREMENTS: Array<[RegExp, string]> = [
  [/\bhall ticket\b|\badmit card\b/i, "Carry hall ticket / admit card"],
  [/\b(?:college\s+)?id\s*card\b/i, "Bring ID card"],
  [/\bresume\b|\bcv\b/i, "Prepare updated resume"],
  [/\bmarksheet\b|\btranscript\b/i, "Attach marksheet / transcript"],
  [/\bconsent\s+form\b/i, "Submit signed consent form"],
  [/\bpassport(?:\s*size)?\s*photo\b/i, "Keep passport-size photo ready"],
  [/\blaptop\b/i, "Bring laptop"],
  [/\bpdf\s*(?:format|only|file)\b/i, "Upload file in PDF format"]
];

export function isCancellationText(text: string): boolean {
  if (!text || !text.trim()) return false;
  if (NEGATIVE_CANCEL_GUARD.test(text) && !/\b(exam|interview|meeting|assignment|submission|event|class)\b/i.test(text)) {
    return false;
  }
  return CANCEL_PATTERN.test(text);
}

/**
 * Extracts a compact, privacy-safe action checklist (bullet steps, required documents,
 * and safe https:// portal links). Never stores raw email bodies or OTP/phone/ID strings.
 */
export function extractActionChecklist(text: string, maxItems = 6): ChecklistItem[] {
  if (!text || !text.trim()) return [];
  const items: ChecklistItem[] = [];
  const seen = new Set<string>();

  const push = (rawLabel: string, url?: string) => {
    if (items.length >= maxItems) return;
    const cleaned = redactSensitiveText(rawLabel.replace(/\s+/g, " ").trim()).slice(0, 120);
    if (cleaned.length < 5) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    items.push(url ? { label: cleaned, url } : { label: cleaned });
  };

  // 1. Required documents / items
  for (const [pattern, label] of DOC_REQUIREMENTS) {
    if (pattern.test(text)) push(label);
  }

  // 2. Concise bullet / numbered action lines
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (items.length >= maxItems) break;
    const match = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.{8,140})$/);
    if (!match) continue;
    const step = match[1].trim();
    if (/\b(unsubscribe|privacy policy|copyright|all rights reserved)\b/i.test(step)) continue;
    push(step);
  }

  // 3. Up to 2 safe HTTPS portal/form links (excluding unsubscribe/tracking links)
  const urls = text.match(/https:\/\/[^\s<>"')]+/gi) ?? [];
  let linkCount = 0;
  for (const rawUrl of urls) {
    if (items.length >= maxItems || linkCount >= 2) break;
    const cleanUrl = rawUrl.replace(/[.,;!?]+$/, "");
    if (/unsubscribe|opt[-_]?out|track|pixel|mailto|facebook\.com|instagram\.com|twitter\.com/i.test(cleanUrl)) {
      continue;
    }
    try {
      const parsed = new URL(cleanUrl);
      if (parsed.protocol !== "https:") continue;
      const host = parsed.hostname.replace(/^www\./, "");
      push(`Open link (${host})`, cleanUrl);
      linkCount++;
    } catch {
      // Skip malformed URLs.
    }
  }

  return items;
}

function unescapePdfString(raw: string): string {
  return raw
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, " ")
    .replace(/\\t/g, " ")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/\\\\/g, "\\");
}

function extractPdfOperatorsText(chunk: string): string {
  const parts: string[] = [];
  // Literal text strings passed to Tj / ' / "
  const tjRe = /\(((?:\\.|[^\\()])*)\)\s*(?:Tj|'|")/g;
  let m: RegExpExecArray | null;
  while ((m = tjRe.exec(chunk)) !== null) {
    const text = unescapePdfString(m[1]).trim();
    if (text) parts.push(text);
  }
  // Arrays of strings passed to TJ
  const arrayRe = /\[([\s\S]{1,2000}?)\]\s*TJ/g;
  while ((m = arrayRe.exec(chunk)) !== null) {
    const inner = m[1];
    const strRe = /\(((?:\\.|[^\\()])*)\)/g;
    let s: RegExpExecArray | null;
    const joined: string[] = [];
    while ((s = strRe.exec(inner)) !== null) {
      joined.push(unescapePdfString(s[1]));
    }
    const line = joined.join("").trim();
    if (line) parts.push(line);
  }
  return parts.join(" ");
}

/**
 * Lightweight, zero-dependency, in-memory text PDF extractor using Node's built-in zlib.
 * Handles both uncompressed and FlateDecode text streams cleanly.
 * Capped to 2 MB input and 20 KB extracted text; raw PDF bytes are never stored or logged.
 */
export function extractTextFromPdfBuffer(buffer: Buffer): string {
  if (!buffer || buffer.length === 0 || buffer.length > 2 * 1024 * 1024) {
    return "";
  }
  const header = buffer.subarray(0, 8).toString("latin1");
  if (!header.startsWith("%PDF-")) {
    return "";
  }

  const out: string[] = [];
  const rawLatin = buffer.toString("latin1");
  const streamStartRe = /stream\r?\n/g;
  let match: RegExpExecArray | null;

  while ((match = streamStartRe.exec(rawLatin)) !== null && out.join(" ").length < 20_000) {
    const startIdx = match.index + match[0].length;
    const endIdx = rawLatin.indexOf("endstream", startIdx);
    if (endIdx < 0 || endIdx - startIdx > 512 * 1024) continue;

    let endTrimmed = endIdx;
    while (endTrimmed > startIdx && (buffer[endTrimmed - 1] === 0x0a || buffer[endTrimmed - 1] === 0x0d)) {
      endTrimmed--;
    }
    const slice = buffer.subarray(startIdx, endTrimmed);
    let content = "";
    try {
      // Bound inflated size to 2 MB to block zip-bomb / decompression-bomb DoS.
      content = zlib.inflateSync(slice, { maxOutputLength: 2 * 1024 * 1024 }).toString("latin1");
    } catch {
      try {
        content = zlib.inflateRawSync(slice, { maxOutputLength: 2 * 1024 * 1024 }).toString("latin1");
      } catch {
        content = slice.toString("latin1");
      }
    }
    const extracted = extractPdfOperatorsText(content);
    if (extracted) out.push(extracted);
  }

  // Fallback for very small flat PDFs without compressed streams.
  if (out.length === 0) {
    const fallback = extractPdfOperatorsText(rawLatin);
    if (fallback) out.push(fallback);
  }

  return out.join("\n").replace(/[ \t]{2,}/g, " ").trim().slice(0, 20_000);
}
