export const DEFAULT_CHALLENGE_TIMEOUT_SECONDS = 86_400;

export const CHALLENGE_TIMEOUT_OPTIONS = [
  { label: "24 hours (recommended)", seconds: 86_400 },
  { label: "48 hours", seconds: 172_800 },
  { label: "3 days", seconds: 259_200 },
  { label: "7 days", seconds: 604_800 },
  { label: "1 hour (fast test)", seconds: 3_600 },
] as const;

export function formatUtcDeadline(unixSeconds: number): string {
  const date = new Date(unixSeconds * 1000);
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
    .format(date)
    .replace(/\s+at\s+/i, ", ")
    .replace(/\b24:(\d{2})\b/, "00:$1");
  return `${formatted} UTC`;
}

export function normalizeReferenceUrl(raw?: string | null): string | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function buildCreativeTvVideoUrl(videoAssetId?: string | null): string | null {
  const trimmed = (videoAssetId || "").trim();
  if (!trimmed) return null;
  return `https://tv.creativeplatform.xyz/discover/${encodeURIComponent(trimmed)}`;
}

const GENERATED_DEADLINE_SUFFIX_RE =
  /\s+before\s+[A-Z][a-z]+\s+\d{1,2},\s+\d{4},\s+\d{2}:\d{2}\s+UTC$/;

/**
 * Formats self-contained, juror-readable on-chain Reality.eth question text by
 * automatically embedding the canonical reference link (when provided) and
 * exact UTC deadline.
 */
export function formatSelfContainedQuestionText(params: {
  title: string;
  sourceUrl?: string | null;
  deadlineUnixSeconds: number;
}): string {
  const baseRaw = params.title.trim().replaceAll("\u241f", " ");
  if (!baseRaw) return "";

  const hadQuestionMark = baseRaw.endsWith("?");
  let body = (hadQuestionMark ? baseRaw.slice(0, -1).trim() : baseRaw)
    .replace(GENERATED_DEADLINE_SUFFIX_RE, "")
    .trim();

  const referenceUrl = normalizeReferenceUrl(params.sourceUrl);
  if (referenceUrl && !body.includes(referenceUrl)) {
    body = `${body} (${referenceUrl})`;
  }

  const hasDeadline =
    Number.isFinite(params.deadlineUnixSeconds) && params.deadlineUnixSeconds > 0;
  if (hasDeadline) {
    const deadlineLabel = formatUtcDeadline(params.deadlineUnixSeconds);
    if (!body.includes(deadlineLabel)) {
      body = `${body} before ${deadlineLabel}`;
    }
  }

  return hadQuestionMark || hasDeadline ? `${body}?` : body;
}
