/**
 * Freshness window for prefetched playback sources.
 *
 * Homepage playback URLs carry a viewer JWT minted with a 60 minute expiry
 * (see signViewerToken in lib/livepeer/sign-jwt-handler.ts). Prefetched
 * sources stay reusable for 50 minutes so playback never starts on a token
 * that is about to die mid-stream.
 */

/** Viewer JWT lifetime behind a prefetched playback URL, in milliseconds. */
export const PLAYBACK_SOURCE_TTL_MS = 3_600_000;

/** How long a prefetched source may be reused before a tap refetches it. */
export const PLAYBACK_SOURCE_FRESH_MS = 3_000_000;

export function isPlaybackSourceFresh(
  fetchedAtMs: number | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (typeof fetchedAtMs !== "number" || Number.isNaN(fetchedAtMs)) return false;
  return nowMs - fetchedAtMs < PLAYBACK_SOURCE_FRESH_MS;
}
