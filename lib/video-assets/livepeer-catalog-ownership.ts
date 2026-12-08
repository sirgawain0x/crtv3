import "server-only";

import {
  getLivepeerAsset,
  getLivepeerStreamOrNull,
  getStreamSessions,
} from "@/lib/livepeer/studio-api";
import { livepeerCreatorMatchesCaller } from "@/lib/video-assets/creator-identity";
import type { AssetSummary, CreatorIdRef } from "@/lib/video-provider/types";
import { getStreamByPlaybackId, getStreamByStreamId } from "@/services/streams";
import {
  LivepeerCatalogAssetNotFoundError,
  LivepeerCatalogForbiddenError,
} from "@/lib/video-assets/catalog-errors";

function readCreatorAddress(asset: AssetSummary & { creatorId?: CreatorIdRef }): string | null {
  const value = asset.creatorId?.value;
  return typeof value === "string" && value.length > 0 ? value.toLowerCase() : null;
}

function readRecordingSessionId(asset: AssetSummary): string | null {
  if (asset.source?.type !== "recording") {
    return null;
  }
  const sessionId = asset.source.sessionId;
  return typeof sessionId === "string" && sessionId.length > 0 ? sessionId : null;
}

/**
 * Livepeer Studio OpenAPI (api/studio.yaml): recording asset source is
 * `{ type: "recording", sessionId }` (no streamId on the asset).
 */
function readClipSourceFields(asset: AssetSummary): {
  sessionId: string | null;
  sourcePlaybackId: string | null;
} {
  if (asset.source?.type !== "clip") {
    return { sessionId: null, sourcePlaybackId: null };
  }
  // Clip source shape: AssetSchemasSource3 — type "clip", optional sessionId / playbackId
  const sessionId = asset.source.sessionId;
  const sourcePlaybackId = (asset.source as { playbackId?: string }).playbackId;
  return {
    sessionId: typeof sessionId === "string" && sessionId.length > 0 ? sessionId : null,
    sourcePlaybackId:
      typeof sourcePlaybackId === "string" && sourcePlaybackId.length > 0
        ? sourcePlaybackId
        : null,
  };
}

async function sessionBelongsToStream(
  streamId: string,
  sessionId: string,
): Promise<boolean> {
  const sessions = await getStreamSessions(streamId, { record: true });
  return sessions.some((session) => session.id === sessionId);
}

async function proveClipDerivesFromParentStream(
  asset: AssetSummary,
  parentStream: { stream_id: string; playback_id: string },
): Promise<void> {
  const { sessionId, sourcePlaybackId } = readClipSourceFields(asset);
  if (asset.source?.type !== "clip") {
    throw new LivepeerCatalogForbiddenError("Livepeer asset is not a clip");
  }

  const matchesPlayback = sourcePlaybackId === parentStream.playback_id;
  const matchesSession =
    sessionId != null &&
    (await sessionBelongsToStream(parentStream.stream_id, sessionId));

  if (!matchesPlayback && !matchesSession) {
    throw new LivepeerCatalogForbiddenError(
      "Clip provenance does not match parent stream",
    );
  }
}

export async function fetchVerifiedLivepeerAsset(assetId: string): Promise<AssetSummary> {
  const asset = await getLivepeerAsset(assetId);
  if (!asset?.id) {
    throw new LivepeerCatalogAssetNotFoundError();
  }
  if (!asset.playbackId) {
    throw new LivepeerCatalogForbiddenError("Livepeer asset is missing playbackId");
  }
  return asset;
}

export type VerifyClipCatalogParams = {
  assetId: string;
  playbackIdFromClient: string;
  parentPlaybackId: string;
  clipperAddress: string;
};

export type VerifiedClipCatalog = {
  asset: AssetSummary & { playbackId: string };
  parentPlaybackId: string;
  parentStoryIpId: string | null;
};

/**
 * Resolves clip identity from Livepeer and verifies the authenticated clipper may catalog it.
 * Rejects client playbackId tampering; canonical playbackId always comes from Livepeer.
 */
export async function verifyLivepeerClipForCatalog(
  params: VerifyClipCatalogParams,
): Promise<VerifiedClipCatalog> {
  const asset = await fetchVerifiedLivepeerAsset(params.assetId);
  const canonicalPlaybackId = asset.playbackId!;

  if (params.playbackIdFromClient !== canonicalPlaybackId) {
    throw new LivepeerCatalogForbiddenError(
      "Client playbackId does not match Livepeer asset",
    );
  }

  const parentStream = await getStreamByPlaybackId(params.parentPlaybackId);
  if (!parentStream?.stream_id || !parentStream.playback_id) {
    throw new LivepeerCatalogForbiddenError("Parent stream not found for clip");
  }

  await proveClipDerivesFromParentStream(asset, {
    stream_id: parentStream.stream_id,
    playback_id: parentStream.playback_id,
  });

  if (parentStream.allow_clipping === false) {
    throw new LivepeerCatalogForbiddenError(
      "Clipping is disabled on the parent stream",
    );
  }

  const creatorOnAsset = readCreatorAddress(asset as AssetSummary & { creatorId?: CreatorIdRef });
  const clipper = params.clipperAddress.toLowerCase();

  if (creatorOnAsset) {
    if (!(await livepeerCreatorMatchesCaller(clipper, creatorOnAsset))) {
      throw new LivepeerCatalogForbiddenError(
        "Livepeer asset creatorId does not match authenticated clipper",
      );
    }
  }

  return {
    asset: { ...asset, playbackId: canonicalPlaybackId },
    parentPlaybackId: parentStream.playback_id,
    parentStoryIpId: parentStream.story_ip_id ?? null,
  };
}

export async function verifyLivepeerRecordingForCatalog(
  asset: AssetSummary,
  expectedCreatorId: string,
  parentStreamId: string,
): Promise<AssetSummary & { playbackId: string }> {
  if (!asset.id || !asset.playbackId) {
    throw new LivepeerCatalogForbiddenError("Recording asset identity incomplete");
  }

  if (asset.source?.type !== "recording") {
    throw new LivepeerCatalogForbiddenError("Asset is not a stream recording");
  }

  const sessionId = readRecordingSessionId(asset);
  if (!sessionId) {
    throw new LivepeerCatalogForbiddenError("Recording asset missing sessionId");
  }

  if (!(await sessionBelongsToStream(parentStreamId, sessionId))) {
    throw new LivepeerCatalogForbiddenError(
      "Recording session does not belong to parent stream",
    );
  }

  const stream = await getStreamByStreamId(parentStreamId);
  if (!stream) {
    throw new LivepeerCatalogForbiddenError("No catalog stream for recording source");
  }

  if (
    !(await livepeerCreatorMatchesCaller(expectedCreatorId, stream.creator_id))
  ) {
    throw new LivepeerCatalogForbiddenError(
      "Recording stream creator does not match catalog owner",
    );
  }

  const livepeerStream = await getLivepeerStreamOrNull(parentStreamId);
  const livepeerCreator = livepeerStream
    ? readCreatorAddress(livepeerStream as typeof livepeerStream & { creatorId?: CreatorIdRef })
    : null;
  if (
    livepeerCreator &&
    !(await livepeerCreatorMatchesCaller(expectedCreatorId, livepeerCreator))
  ) {
    throw new LivepeerCatalogForbiddenError(
      "Livepeer stream creatorId does not match catalog owner",
    );
  }

  return { ...asset, playbackId: asset.playbackId };
}