export const DEFAULT_MIXTAPE_ORIGIN = "https://mixtape.creativeplatform.xyz";

const ALLOWED_MIXTAPE_HOSTS = new Set([
  "mixtape.creativeplatform.xyz",
  "air.creativeplatform.xyz",
  "localhost",
  "127.0.0.1",
]);

export type ResolvedMixtapeEmbed = {
  embedUrl: string;
  openUrl: string;
  origin: string;
};

function safeEncodeSegment(raw: string): string | null {
  try {
    return encodeURIComponent(decodeURIComponent(raw));
  } catch {
    return null;
  }
}

function getConfiguredMixtapeOrigin(): string {
  const raw = process.env.NEXT_PUBLIC_MIXTAPE_URL?.trim();
  if (!raw) return DEFAULT_MIXTAPE_ORIGIN;
  try {
    return new URL(raw).origin;
  } catch {
    return DEFAULT_MIXTAPE_ORIGIN;
  }
}

/**
 * Resolves any Mixtape playlist or station URL into a chromeless `/app/embed/...` iframe URL.
 * Automatically upgrades legacy `air.creativeplatform.xyz` URLs to the canonical Mixtape origin.
 */
export function resolveMixtapeEmbedUrl(rawUrl: string | null | undefined): ResolvedMixtapeEmbed | null {
  if (!rawUrl || !rawUrl.trim()) return null;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;

  const configuredOrigin = getConfiguredMixtapeOrigin();
  let configuredHost = "";
  try {
    configuredHost = new URL(configuredOrigin).hostname.toLowerCase();
  } catch {
    configuredHost = "";
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_MIXTAPE_HOSTS.has(host) && host !== configuredHost) return null;

  const isLegacyAir = host === "air.creativeplatform.xyz";
  const targetOrigin = isLegacyAir ? configuredOrigin : parsed.origin;
  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";

  // Already an embed URL
  if (/^\/app\/embed\/(m|mix|s)\/[^/]+$/.test(pathname)) {
    const openPath = pathname.replace("/app/embed/", "/app/");
    return {
      embedUrl: `${targetOrigin}${pathname}`,
      openUrl: `${targetOrigin}${openPath === pathname ? pathname : openPath.replace(/^\/app\/mix\//, "/app?mix=")}`,
      origin: targetOrigin,
    };
  }

  // Public mix by slug: /app/m/:slug
  const slugMatch = /^\/app\/m\/([^/]+)$/.exec(pathname);
  if (slugMatch) {
    const slug = safeEncodeSegment(slugMatch[1]);
    if (!slug) return null;
    return {
      embedUrl: `${targetOrigin}/app/embed/m/${slug}`,
      openUrl: `${targetOrigin}/app/m/${slug}`,
      origin: targetOrigin,
    };
  }

  // Station by handle: /app/s/:handle
  const stationMatch = /^\/app\/s\/([^/]+)$/.exec(pathname);
  if (stationMatch) {
    const handle = safeEncodeSegment(stationMatch[1]);
    if (!handle) return null;
    return {
      embedUrl: `${targetOrigin}/app/embed/s/${handle}`,
      openUrl: `${targetOrigin}/app/s/${handle}`,
      origin: targetOrigin,
    };
  }

  // Numeric mix via query param: /app?mix=4
  const mixId = parsed.searchParams.get("mix")?.trim();
  if ((pathname === "/app" || pathname === "/") && mixId && /^\d+$/.test(mixId)) {
    return {
      embedUrl: `${targetOrigin}/app/embed/mix/${mixId}`,
      openUrl: `${targetOrigin}/app?mix=${mixId}`,
      origin: targetOrigin,
    };
  }

  return null;
}
