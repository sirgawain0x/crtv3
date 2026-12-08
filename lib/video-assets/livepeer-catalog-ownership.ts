import "server-only";

import { getLivepeerAsset, getLivepeerStreamOrNull } from "@/lib/livepeer/studio-api";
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

function readSourceStreamId(asset: AssetSummary): string | null {
  const streamId = asset.source?.streamId;
  return typeof streamId === "string" && streamId.length > 0 ? streamId : null;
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

  const sourceStreamId = readSourceStreamId(asset);
  if (sourceStreamId && sourceStreamId !== parentStream.stream_id) {
    throw new LivepeerCatalogForbiddenError(
      "Clip asset source stream does not match parent playback",
    );
  }

  if (parentStream.allow_clipping === false) {
    throw new LivepeerCatalogForbiddenError(
      "Clipping is disabled on the parent stream",
    );
  }

  const creatorOnAsset = readCreatorAddress(asset as AssetSummary & { creatorId?: CreatorIdRef });
  const clipper = params.clipperAddress.toLowerCase();

  if (creatorOnAsset) {
    if (creatorOnAsset !== clipper) {
      throw new LivepeerCatalogForbiddenError(
        "Livepeer asset creatorId does not match authenticated clipper",
      );
    }
  } else if (asset.source?.type === "clip") {
    // Viewer clips often lack creatorId on the asset; require a source stream binding to our parent.
    if (!sourceStreamId) {
      throw new LivepeerCatalogForbiddenError(
        "Clip asset is missing source stream linkage",
      );
    }
  } else {
    throw new LivepeerCatalogForbiddenError(
      "Unsupported Livepeer asset type for clip catalog",
    );
  }

  return {
    asset: { ...asset, playbackId: canonicalPlaybackId },
    parentPlaybackId: parentStream.playback_id,
  };
}

export async function verifyLivepeerRecordingForCatalog(
  asset: AssetSummary,
  expectedCreatorId: string,
): Promise<AssetSummary & { playbackId: string }> {
  if (!asset.id || !asset.playbackId) {
    throw new LivepeerCatalogForbiddenError("Recording asset identity incomplete");
  }

  if (asset.source?.type !== "recording") {
    throw new LivepeerCatalogForbiddenError("Asset is not a stream recording");
  }

  const streamId = readSourceStreamId(asset);
  if (!streamId) {
    throw new LivepeerCatalogForbiddenError("Recording asset missing source stream");
  }

  const stream = await getStreamByStreamId(streamId);
  if (!stream) {
    throw new LivepeerCatalogForbiddenError("No catalog stream for recording source");
  }

  if (stream.creator_id.toLowerCase() !== expectedCreatorId.toLowerCase()) {
    throw new LivepeerCatalogForbiddenError(
      "Recording stream creator does not match catalog owner",
    );
  }

  const livepeerStream = await getLivepeerStreamOrNull(streamId);
  const livepeerCreator = livepeerStream
    ? readCreatorAddress(livepeerStream as typeof livepeerStream & { creatorId?: CreatorIdRef })
    : null;
  if (
    livepeerCreator &&
    livepeerCreator !== expectedCreatorId.toLowerCase()
  ) {
    throw new LivepeerCatalogForbiddenError(
      "Livepeer stream creatorId does not match catalog owner",
    );
  }

  return { ...asset, playbackId: asset.playbackId };
}