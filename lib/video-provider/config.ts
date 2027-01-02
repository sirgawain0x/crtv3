import { serverLogger } from "@/lib/utils/logger";

export type VideoProviderId = "livepeer" | "frameworks";
export type VodProviderId = VideoProviderId | "bunny";

const DEFAULT_PROVIDER: VideoProviderId = "livepeer";

let lastInvalidVideoProviderWarning: string | undefined;
let lastInvalidVodProviderWarning: string | undefined;

/** Server-side selector for the video backend (default: Livepeer, unchanged in prod). */
export function resolveVideoProviderId(): VideoProviderId {
  const raw = process.env.VIDEO_PROVIDER?.trim().toLowerCase();
  if (raw === "frameworks" || raw === "livepeer") {
    return raw;
  }
  if (raw) {
    if (lastInvalidVideoProviderWarning !== raw) {
      lastInvalidVideoProviderWarning = raw;
      serverLogger.warn(
        "[video-provider] Ignoring invalid VIDEO_PROVIDER; falling back to livepeer",
        { provided: process.env.VIDEO_PROVIDER?.trim(), fallback: DEFAULT_PROVIDER },
      );
    }
  }
  return DEFAULT_PROVIDER;
}

/**
 * Server-side selector for VOD storage/playback. Defaults to VIDEO_PROVIDER
 * when VOD_PROVIDER is unset so existing deployments behave identically.
 */
export function resolveVodProviderId(): VodProviderId {
  const raw = process.env.VOD_PROVIDER?.trim().toLowerCase();
  if (raw === "bunny" || raw === "frameworks" || raw === "livepeer") {
    return raw;
  }
  if (raw) {
    if (lastInvalidVodProviderWarning !== raw) {
      lastInvalidVodProviderWarning = raw;
      const fallback = resolveVideoProviderId();
      serverLogger.warn(
        "[video-provider] Ignoring invalid VOD_PROVIDER; falling back to VIDEO_PROVIDER",
        { provided: process.env.VOD_PROVIDER?.trim(), fallback },
      );
    }
  }
  return resolveVideoProviderId();
}

/** Test helper — reset invalid-provider warning dedupe. */
export function resetInvalidVideoProviderWarningForTests(): void {
  lastInvalidVideoProviderWarning = undefined;
  lastInvalidVodProviderWarning = undefined;
}

export function bunnyStreamLibraryId(): string | undefined {
  const id = process.env.BUNNY_STREAM_LIBRARY_ID?.trim();
  return id || undefined;
}

export function bunnyStreamApiKey(): string | undefined {
  const key = process.env.BUNNY_STREAM_API_KEY?.trim();
  return key || undefined;
}

export function bunnyStreamReadOnlyApiKey(): string | undefined {
  const key = process.env.BUNNY_STREAM_READ_ONLY_API_KEY?.trim();
  return key || undefined;
}

export function bunnyStreamCdnHostname(): string | undefined {
  const raw = process.env.BUNNY_STREAM_CDN_HOSTNAME?.trim();
  if (!raw) return undefined;
  return raw.replace(/^https?:\/\//i, "").replace(/\/+$/, "") || undefined;
}

export function bunnyStreamTokenKey(): string | undefined {
  const key = process.env.BUNNY_STREAM_TOKEN_KEY?.trim();
  return key || undefined;
}

export function isBunnyStreamConfigured(): boolean {
  return Boolean(
    bunnyStreamLibraryId() &&
      bunnyStreamApiKey() &&
      bunnyStreamCdnHostname(),
  );
}

export function frameworksGraphqlUrl(): string {
  const raw =
    process.env.FRAMEWORKS_GRAPHQL_URL?.trim() ||
    "https://bridge.frameworks.network/graphql";
  return raw.replace(/\/$/, "");
}

export function frameworksApiToken(): string | undefined {
  const token = process.env.FRAMEWORKS_API_TOKEN?.trim();
  return token || undefined;
}

export function isFrameworksConfigured(): boolean {
  return Boolean(frameworksApiToken() && frameworksGraphqlUrl());
}

/** Native FrameWorks replays stay off until independent access is verified. */
export function frameworksReplayEnabled(): boolean {
  return process.env.FRAMEWORKS_NATIVE_REPLAY_ENABLED === "true";
}
