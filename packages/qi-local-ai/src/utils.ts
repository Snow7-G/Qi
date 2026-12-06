// P-0001, D-0001, F-0001
import { createHash } from "node:crypto";
import type { Clock } from "./types.js";

export const systemClock: Clock = {
  now: () => Date.now(),
};

export function createFixedClock(initialMs: number): Clock & { advance(ms: number): void; set(ms: number): void } {
  let current = initialMs;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
    set: (ms: number) => {
      current = ms;
    },
  };
}

export function normalizeTextForHash(text: string): string {
  return text.replace(/\r\n/g, "\n").trim().replace(/\s+/g, " ");
}

export function hashNormalizedText(text: string): string {
  return createHash("sha256").update(normalizeTextForHash(text), "utf8").digest("hex");
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkCount += 1;
    }
  }
  const nonCjk = text.length - cjkCount;
  return Math.max(1, Math.ceil(cjkCount * 0.8 + nonCjk / 4));
}

export function truncateWithMarker(text: string, maxChars: number, refId?: string): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  const suffix = refId ? `; excerpt_id=${refId}` : "";
  const probeMarker = `\n[... truncated ${text.length} chars${suffix} ...]\n`;
  if (maxChars <= probeMarker.length + 16) {
    return text.slice(0, maxChars);
  }
  const available = maxChars - probeMarker.length;
  const headLen = Math.ceil(available * 0.6);
  const tailLen = Math.max(0, available - headLen);
  const omitted = Math.max(1, text.length - headLen - tailLen);
  const marker = `\n[... truncated ${omitted} chars${suffix} ...]\n`;
  return `${text.slice(0, headLen)}${marker}${tailLen > 0 ? text.slice(text.length - tailLen) : ""}`;
}

export function extractStrictJson(raw: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: "empty json payload" };
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  const candidate = fenced && fenced[1] !== undefined ? fenced[1].trim() : trimmed;
  if (!candidate.startsWith("{") && !candidate.startsWith("[")) {
    return { ok: false, error: "non-json prose payload" };
  }
  try {
    return { ok: true, value: JSON.parse(candidate) as unknown };
  } catch {
    return { ok: false, error: "invalid json payload" };
  }
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isValidUnitScore(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number | undefined, label: string): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}
