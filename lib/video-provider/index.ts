import type { VideoProvider } from "./interface";
import {
  resetInvalidVideoProviderWarningForTests,
  resolveVideoProviderId,
  resolveVodProviderId,
  isBunnyStreamConfigured,
  type VideoProviderId,
  type VodProviderId,
} from "./config";
import { livepeerVideoProvider } from "./livepeer-provider";
import { frameworksVideoProvider } from "./frameworks-provider";
import { bunnyAssets } from "./bunny/assets";
import { VideoProviderNotConfiguredError } from "./errors";
import { assertUploadsAndAssetsAvailable } from "./uploads-assets-guard";
import { assertStreamCreationAvailable } from "./streams-create-guard";

export type { VideoProvider } from "./interface";
export type { VideoProviderId, VodProviderId } from "./config";
export type {
  AssetSummary,
  CreateClipParams,
  CreateClipResult,
  CreateStreamParams,
  CreatedStream,
  PlaybackInfoResult,
  StreamSession,
  StreamSummary,
} from "./types";
export {
  FrameworksGraphqlUnionError,
  FrameworksPlaybackSigningError,
  VideoProviderNotConfiguredError,
  VideoProviderNotImplementedError,
} from "./errors";
export { verifyFrameworksWebhookSignature } from "./frameworks/webhooks";
export {
  resolveVideoProviderId,
  resolveVodProviderId,
  frameworksGraphqlUrl,
  isFrameworksConfigured,
  isBunnyStreamConfigured,
} from "./config";
export {
  assertUploadsAndAssetsAvailable,
  FrameWorksUploadsAssetsUnavailableError,
} from "./uploads-assets-guard";
export {
  assertStreamCreationAvailable,
  FrameWorksStreamsCreateUnavailableError,
} from "./streams-create-guard";

let cached: VideoProvider | undefined;

export function getVideoProviderId(): VideoProviderId {
  return resolveVideoProviderId();
}

/** Upload/asset boundary guard (#406 removes this when FrameWorks assets ship). */
export function requireVideoProviderForUploadsAndAssets(
  operation: string,
): VideoProvider {
  assertUploadsAndAssetsAvailable(operation);
  return getVideoProvider();
}

/**
 * Resolve the VOD assets adapter (Bunny Stream when VOD_PROVIDER=bunny,
 * otherwise the active VIDEO_PROVIDER assets adapter).
 */
export function getVodAssetsAdapter(): VideoProvider["assets"] {
  if (resolveVodProviderId() === "bunny") {
    if (!isBunnyStreamConfigured()) {
      throw new VideoProviderNotConfiguredError("bunny");
    }
    return bunnyAssets;
  }
  return getVideoProvider().assets;
}

/** VOD assets adapter with the FrameWorks upload guard applied when not on Bunny. */
export function requireVodAssetsAdapter(
  operation: string,
): VideoProvider["assets"] {
  if (resolveVodProviderId() === "bunny") {
    if (!isBunnyStreamConfigured()) {
      throw new VideoProviderNotConfiguredError("bunny");
    }
    return bunnyAssets;
  }
  return requireVideoProviderForUploadsAndAssets(operation).assets;
}

/** Stream-create boundary guard (#404 removes this when FrameWorks create ships). */
export function requireVideoProviderForStreamCreate(
  operation: string,
): VideoProvider {
  assertStreamCreationAvailable(operation);
  return getVideoProvider();
}

/** Returns the video provider implementation for an explicit provider ID. */
export function getVideoProviderById(id: VideoProviderId): VideoProvider {
  return id === "frameworks" ? frameworksVideoProvider : livepeerVideoProvider;
}

/**
 * Resolve the assets adapter for a row's explicit provider ID without falling
 * back to the globally configured VIDEO_PROVIDER.
 */
export function requireProviderAssetsForId(
  id: VideoProviderId,
  operation: string,
): VideoProvider["assets"] {
  if (id === "frameworks") {
    assertUploadsAndAssetsAvailable(operation);
    return frameworksVideoProvider.assets;
  }
  return livepeerVideoProvider.assets;
}

/** Returns the active server-side video provider (default Livepeer). */
export function getVideoProvider(): VideoProvider {
  const id = resolveVideoProviderId();
  if (cached?.id === id) {
    return cached;
  }
  cached = id === "frameworks" ? frameworksVideoProvider : livepeerVideoProvider;
  return cached;
}

/** Test helper — reset singleton between cases. */
export function resetVideoProviderForTests(): void {
  cached = undefined;
  resetInvalidVideoProviderWarningForTests();
}
