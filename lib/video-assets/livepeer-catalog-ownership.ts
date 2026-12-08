import "server-only";

import {
  getLivepeerAsset,
  getLivepeerStreamOrNull,
  getStreamSessions,
} from "@/lib/livepeer/studio-api";
import { livepeerCreatorMatchesCaller } from "@/lib/video-assets/creator-identity";
import type { AssetSource, AssetSummary, CreatorIdRef } from "@/lib/video-provider/types";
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
 * Livepeer Studio OpenAPI (api/studio.yaml) / SDK Asset3 clip source fields.
 */
function readClipSourceFields(asset: AssetSummary): {
  sessionId: string | null;
  sourcePlaybackId: string | null;
  sourceId: string | null;
  parentAssetId: string | null;
} {
  if (asset.source?.type !== "clip") {
    return {
      sessionId: null,
      sourcePlaybackId: null,
      sourceId: null,
      parentAssetId: null,
    };
  }
  const src: AssetSource = asset.source;
  const pick = (value: unknown) =>
    typeof value === "string" && value.length > 0 ? value : null;
  return {
    sessionId: pick(src.sessionId),
    sourcePlaybackId: pick(src.playbackId),
    sourceId: pick(src.sourceId),
    parentAssetId: pick(src.assetId),
  };
}

async function sessionBelongsToStream(
  streamId: string,
  sessionId: string,
): Promise<boolean> {
  const sessions = await getStreamSessions(streamId, { record: true });
  return sessions.some((session) => session.id === sessionId);
}

async function referencedSourceProvesParentStream(
  referenceId: string,
  parentStream: { stream_id: string; playback_id: string },
): Promise<boolean> {
  if (referenceId === parentStream.stream_id) {
    return true;
  }

  const referenced = await getLivepeerAsset(referenceId);
  if (!referenced) {
    return false;
  }

  if (referenced.playbackId === parentStream.playback_id) {
    return true;
  }

  const recordingSession = readRecordingSessionId(referenced);
  if (
    recordingSession &&
    (await sessionBelongsToStream(parentStream.stream_id, recordingSession))
  ) {
    return true;
  }

  const clipFields = readClipSourceFields(referenced);
  if (clipFields.sourcePlaybackId === parentStream.playback_id) {
    return true;
  }
  if (
    clipFields.sessionId &&
    (await sessionBelongsToStream(parentStream.stream_id, clipFields.sessionId))
  ) {
    return true;
  }

  return false;
}

async function proveClipDerivesFromParentStream(
  asset: AssetSummary,
  parentStream: { stream_id: string; playback_id: string },
): Promise<void> {
  if (asset.source?.type !== "clip") {
    throw new LivepeerCatalogForbiddenError("Livepeer asset is not a clip");
  }

  const { sessionId, sourcePlaybackId, sourceId, parentAssetId } =
    readClipSourceFields(asset);

  let proven = false;

  if (sourcePlaybackId === parentStream.playback_id) {
    proven = true;
  }

  if (
    sessionId != null &&
    (await sessionBelongsToStream(parentStream.stream_id, sessionId))
  ) {
    proven = true;
  }

  const referenceIds = [sourceId, parentAssetId].filter(
    (id): id is string => id != null,
  );
  for (const referenceId of referenceIds) {
    if (await referencedSourceProvesParentStream(referenceId, parentStream)) {
      proven = true;
      break;
    }
  }

  if (!proven) {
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
  // Else: viewer-clip path (intentional). Livepeer commonly omits creatorId on clips taken from
  // livestreams. The clipper need not own the parent stream; proveClipDerivesFromParentStream
  // already ties the asset to parentPlaybackId. Row creator_id stays the authenticated clipper.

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