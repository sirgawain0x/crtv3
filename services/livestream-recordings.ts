"use server";

import { frameworksReplayEnabled, resolveVideoProviderId } from "@/lib/video-provider/config";

import {
  getLivepeerAsset,
  getStreamSessions,
  listRecentRecordingAssets,
  type LivepeerAssetSummary,
} from "@/lib/livepeer/studio-api";
import { resolveParentStreamIdForRecording } from "@/lib/livepeer/recording-parent-stream";
import { getClipThumbnailUrl } from "@/services/livepeer-clips";
import { getStreamByStreamId } from "@/services/streams";
import { verifyLivepeerRecordingForCatalog } from "@/lib/video-assets/livepeer-catalog-ownership";
import {
  LivepeerCatalogForbiddenError,
  PlaybackIdBindingConflictError,
} from "@/lib/video-assets/catalog-errors";
import { createLivestreamVideoAsset } from "@/lib/video-assets/server-catalog";
import { serverLogger } from "@/lib/utils/logger";

function isRecordingAsset(asset: LivepeerAssetSummary): boolean {
  return asset.source?.type === "recording";
}

async function resolveThumbnail(
  playbackId: string,
  streamThumbnail?: string | null
): Promise<string | null> {
  const fromAsset = await getClipThumbnailUrl(playbackId);
  return fromAsset ?? streamThumbnail ?? null;
}

export type PersistRecordingResult =
  | { outcome: "persisted"; row: Awaited<ReturnType<typeof createLivestreamVideoAsset>> }
  | { outcome: "skipped"; reason: string; assetId?: string; streamId?: string };

export async function persistRecordingAsset(
  asset: LivepeerAssetSummary,
  options?: { streamId?: string },
): Promise<PersistRecordingResult> {
  const assetId = asset.id;

  if (resolveVideoProviderId() === "frameworks" && !frameworksReplayEnabled()) {
    return { outcome: "skipped", reason: "frameworks_replay_disabled", assetId };
  }
  if (!isRecordingAsset(asset)) {
    return { outcome: "skipped", reason: "not_recording_asset", assetId };
  }
  if (!assetId || !asset.playbackId) {
    return { outcome: "skipped", reason: "incomplete_asset_identity", assetId };
  }
  if (asset.status?.phase && asset.status.phase !== "ready") {
    return { outcome: "skipped", reason: "asset_not_ready", assetId };
  }

  const resolved = await resolveParentStreamIdForRecording(asset, options?.streamId);
  if (resolved.streamId === null) {
    serverLogger.warn("Could not resolve parent stream for recording asset", {
      assetId,
      reason: resolved.reason,
      webhookStreamHint: options?.streamId ?? null,
    });
    return {
      outcome: "skipped",
      reason: resolved.reason,
      assetId,
    };
  }

  const streamId = resolved.streamId;
  const stream = await getStreamByStreamId(streamId);
  if (!stream) {
    serverLogger.warn("No stream row for recording asset", { streamId, assetId });
    return { outcome: "skipped", reason: "catalog_stream_not_found", assetId, streamId };
  }

  if (stream.save_recording === false) {
    serverLogger.info("Recording persistence skipped: save_recording is false", {
      streamId,
      assetId,
    });
    return { outcome: "skipped", reason: "save_recording_disabled", assetId, streamId };
  }

  let verified: LivepeerAssetSummary & { playbackId: string };
  try {
    verified = await verifyLivepeerRecordingForCatalog(
      asset,
      stream.creator_id,
      streamId,
    );
  } catch (err) {
    if (err instanceof LivepeerCatalogForbiddenError) {
      serverLogger.warn("Recording catalog rejected (permanent)", {
        assetId,
        streamId,
        message: err.message,
      });
      return {
        outcome: "skipped",
        reason: "catalog_forbidden",
        assetId,
        streamId,
      };
    }
    throw err;
  }

  let thumbnailUrl: string | null = stream.thumbnail_url ?? null;
  try {
    thumbnailUrl = await resolveThumbnail(verified.playbackId, stream.thumbnail_url);
  } catch (err) {
    serverLogger.warn("Recording thumbnail resolve failed; persisting without asset thumb", {
      assetId,
      streamId,
      err,
    });
  }

  const durationSec =
    verified.videoSpec?.duration != null
      ? Math.round(verified.videoSpec.duration)
      : null;

  try {
    const row = await createLivestreamVideoAsset({
      assetId: verified.id,
      playbackId: verified.playbackId,
      creatorId: stream.creator_id,
      parentPlaybackId: stream.playback_id,
      title: verified.name ?? stream.name ?? null,
      thumbnailUrl,
      durationSec,
      sessionId: verified.source?.sessionId ?? null,
    });

    serverLogger.info("Persisted livestream recording asset", {
      assetId,
      streamId,
      parentStreamSource: resolved.source,
    });

    return { outcome: "persisted", row };
  } catch (err) {
    if (err instanceof PlaybackIdBindingConflictError) {
      serverLogger.warn("Recording catalog playback conflict (permanent)", {
        assetId,
        streamId,
        message: err.message,
      });
      return {
        outcome: "skipped",
        reason: "playback_id_conflict",
        assetId,
        streamId,
      };
    }
    throw err;
  }
}

async function findRecordingAssetForSession(
  streamId: string,
  sessionId: string
): Promise<LivepeerAssetSummary | null> {
  const direct = await getLivepeerAsset(sessionId);
  if (direct && isRecordingAsset(direct) && direct.status?.phase === "ready") {
    return direct;
  }

  const recent = await listRecentRecordingAssets(30);
  return (
    recent.find(
      (asset) =>
        asset.source?.sessionId === sessionId &&
        asset.status?.phase === "ready"
    ) ?? null
  );
}

/**
 * Best-effort: after a broadcast ends, persist any ready session recordings
 * that do not yet have a video_assets row.
 */
export async function finalizeStreamRecordings(streamId: string) {
  if (resolveVideoProviderId() === "frameworks" && !frameworksReplayEnabled()) {
    return { created: 0, skipped: 0, ignored: true };
  }
  const stream = await getStreamByStreamId(streamId);
  if (!stream) {
    return { created: 0, skipped: 0, error: "Stream not found" };
  }

  if (stream.save_recording === false) {
    return { created: 0, skipped: 0, ignored: true };
  }

  const sessions = await getStreamSessions(streamId, { record: true });
  const readySessions = sessions.filter((s) => s.recordingStatus === "ready");

  let created = 0;
  let skipped = 0;

  for (const session of readySessions) {
    try {
      let asset = await findRecordingAssetForSession(streamId, session.id);

      if (!asset && session.id) {
        asset = await getLivepeerAsset(session.id);
      }

      if (!asset || !isRecordingAsset(asset)) {
        skipped += 1;
        continue;
      }

      const result = await persistRecordingAsset(asset, { streamId });
      if (result.outcome === "persisted") created += 1;
      else skipped += 1;
    } catch (err) {
      serverLogger.error("Failed to finalize session recording", {
        streamId,
        sessionId: session.id,
        err,
      });
      throw err;
    }
  }

  return { created, skipped };
}