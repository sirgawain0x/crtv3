"use client";

import type { VideoProviderId, VodProviderId } from "./config";

type ProviderPayload = {
  provider: VideoProviderId;
  vodProvider: VodProviderId;
};

let cachedPayload: ProviderPayload | null = null;
let inflightRequest: Promise<ProviderPayload> | null = null;

function parseVideoProviderId(value: unknown): VideoProviderId {
  return value === "frameworks" ? "frameworks" : "livepeer";
}

function parseVodProviderId(
  value: unknown,
  fallback: VideoProviderId,
): VodProviderId {
  if (value === "bunny" || value === "frameworks" || value === "livepeer") {
    return value;
  }
  return fallback;
}

function fetchProviderPayload(): Promise<ProviderPayload> {
  if (cachedPayload) return Promise.resolve(cachedPayload);
  inflightRequest ??= fetch("/api/video-provider", { cache: "force-cache" })
    .then(async (res): Promise<ProviderPayload> => {
      if (!res.ok) return { provider: "livepeer", vodProvider: "livepeer" };
      const data = (await res.json()) as {
        provider?: unknown;
        vodProvider?: unknown;
      };
      const provider = parseVideoProviderId(data.provider);
      const vodProvider = parseVodProviderId(data.vodProvider, provider);
      return { provider, vodProvider };
    })
    .catch((): ProviderPayload => ({ provider: "livepeer", vodProvider: "livepeer" }))
    .then((payload) => {
      cachedPayload = payload;
      inflightRequest = null;
      return payload;
    });
  return inflightRequest;
}

/**
 * Client-side video-provider lookup, fetched once per page load and cached.
 * Falls back to livepeer when the endpoint is unreachable.
 */
export function getClientVideoProvider(): Promise<VideoProviderId> {
  return fetchProviderPayload().then((payload) => payload.provider);
}

/**
 * Client-side VOD-provider lookup, sharing the same cached /api/video-provider fetch.
 * Falls back to livepeer when the endpoint is unreachable.
 */
export function getClientVodProvider(): Promise<VodProviderId> {
  return fetchProviderPayload().then((payload) => payload.vodProvider);
}

/** Test helper — reset the module-level cache. */
export function resetClientVideoProviderForTests(): void {
  cachedPayload = null;
  inflightRequest = null;
}
