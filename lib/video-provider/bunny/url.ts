/**
 * Browser-safe Bunny Stream URL helpers (no Node crypto imports).
 */

export function normalizeBunnyHostname(raw?: string | null): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  return trimmed.replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase() || undefined;
}

export function buildBunnyThumbnailUrl(
  videoId: string,
  cdnHostname?: string,
): string | null {
  const host = normalizeBunnyHostname(cdnHostname);
  const id = videoId?.trim();
  if (!host || !id) return null;
  return `https://${host}/${encodeURIComponent(id)}/thumbnail.jpg`;
}

export function isBunnyPlaybackUrl(
  url?: string | null,
  configuredHostname?: string | null,
): boolean {
  if (!url || !url.trim()) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith(".b-cdn.net")) return true;
    const custom = normalizeBunnyHostname(configuredHostname);
    return Boolean(custom && host === custom);
  } catch {
    return false;
  }
}
