"use client";

import type { VideoProviderId } from "./config";

let cachedProvider: VideoProviderId | null = null;
let inflightRequest: Promise<VideoProviderId> | null = null;

/**
 * Client-side video-provider lookup, fetched once per page load and cached.
 * Falls back to livepeer when the endpoint is unreachable.
 */
export function getClientVideoProvider(): Promise<VideoProviderId> {
  if (cachedProvider) return Promise.resolve(cachedProvider);
  inflightRequest ??= fetch("/api/video-provider", { cache: "force-cache" })
    .then(async (res): Promise<VideoProviderId> => {
      if (!res.ok) return "livepeer";
      const data = (await res.json()) as { provider?: unknown };
      const provider: VideoProviderId =
        data.provider === "frameworks" ? "frameworks" : "livepeer";
      cachedProvider = provider;
      return provider;
    })
    .catch(() => "livepeer" as VideoProviderId)
    .finally(() => {
      inflightRequest = null;
    });
  return inflightRequest;
}

/** Test helper — reset the module-level cache. */
export function resetClientVideoProviderForTests(): void {
  cachedProvider = null;
  inflightRequest = null;
}
