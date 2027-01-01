import { isVideoAssetId } from "@/lib/video-provider/asset-id";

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

const CREATIVE_TV_HOSTS = new Set([
  "tv.creativeplatform.xyz",
  "www.tv.creativeplatform.xyz",
  "localhost",
  "127.0.0.1",
]);

/**
 * Extracts a Creative TV video asset ID from a canonical `/discover/<assetId>` URL.
 */
export function extractCreativeTvVideoAssetId(rawUrl?: string | null): string | null {
  const normalized = normalizeReferenceUrl(rawUrl);
  if (!normalized) return null;
  try {
    const parsed = new URL(normalized);
    if (!CREATIVE_TV_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    const match = parsed.pathname.match(/^\/discover\/([^/?#]+)\/?$/i);
    if (!match?.[1]) return null;
    const decoded = decodeURIComponent(match[1]).trim();
    return decoded.length > 0 && isVideoAssetId(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

export function resolveLinkedVideoAssetId(params: {
  selectedVideoAssetId?: string | null;
  selectedVideoUrl?: string | null;
  referenceUrl?: string | null;
  fallbackVideoAssetId?: string | null;
}): string | undefined {
  const trimmedReferenceUrl = params.referenceUrl?.trim() ?? "";
  const selected = params.selectedVideoAssetId?.trim();
  const selectedMatchesReference =
    !trimmedReferenceUrl ||
    !params.selectedVideoUrl ||
    normalizeReferenceUrl(params.selectedVideoUrl) ===
      normalizeReferenceUrl(trimmedReferenceUrl);

  if (selected && selectedMatchesReference && isVideoAssetId(selected)) {
    return selected;
  }

  if (trimmedReferenceUrl) {
    return extractCreativeTvVideoAssetId(trimmedReferenceUrl) ?? undefined;
  }

  const fallback = params.fallbackVideoAssetId?.trim();
  return fallback && isVideoAssetId(fallback) ? fallback : undefined;
}

const INLINE_URL_RE = /https?:\/\/[^\s<>()]+/i;
const TRAILING_URL_PUNCTUATION_RE = /[),.;!?]+$/;

/**
 * Extracts the first HTTP(S) reference URL embedded in a Reality.eth question title.
 */
export function extractReferenceUrlFromText(text?: string | null): string | null {
  if (!text) return null;
  const match = text.match(INLINE_URL_RE);
  if (!match?.[0]) return null;
  const cleaned = match[0].replace(TRAILING_URL_PUNCTUATION_RE, "");
  return normalizeReferenceUrl(cleaned);
}

export type ReferenceLinkPresentation = {
  url: string;
  internalHref: string | null;
  isCreativeTvVideo: boolean;
  label: string;
};

/**
 * Builds presentation metadata for a prediction's reference link so the UI can
 * jump directly back to a Creative TV video (or open external references safely).
 */
export function getReferenceLinkPresentation(
  rawUrl?: string | null
): ReferenceLinkPresentation | null {
  const url = normalizeReferenceUrl(rawUrl);
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const isCreativeTvHost = CREATIVE_TV_HOSTS.has(host);
    const isVideoPath =
      /^\/discover\/[^/?#]+\/?$/i.test(parsed.pathname) ||
      /^\/watch\/[^/?#]+\/?$/i.test(parsed.pathname);
    if (isCreativeTvHost && isVideoPath) {
      return {
        url,
        internalHref: `${parsed.pathname}${parsed.search}${parsed.hash}`,
        isCreativeTvVideo: true,
        label: "Watch linked video",
      };
    }
    return {
      url,
      internalHref: null,
      isCreativeTvVideo: false,
      label: "View reference link",
    };
  } catch {
    return null;
  }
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
