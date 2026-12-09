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
  recordingCatalogProvenanceForActiveProvider,
  type RecordingCatalogProvenance,
} from "@/lib/video-assets/recording-catalog-provenance";
import {
  LivepeerCatalogForbiddenError,
  PlaybackIdBindingConflictError,
} from "@/lib/video-assets/catalog-errors";
import { createLivestreamVideoAsset } from "@/lib/video-assets/server-catalog";
import { syncFrameworksRecordingCatalogGate } from "@/lib/video-provider/frameworks/recording-catalog-gate";
import { toFrameworksStreamNodeId } from "@/lib/video-provider/frameworks/stream-id";
import { serverLogger } from "@/lib/utils/logger";

function isRecordingAsset(asset: LivepeerAssetSummary): boolean {
  return asset.source?.type === "recording";
}

/** Skips that should fail finalize so upstream/webhook callers retry. */
function isTransientPersistSkipReason(reason: string): boolean {
  return reason === "asset_not_ready" || reason === "recording_not_ready";
}

function isTransientUpstreamError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /\(transient\)/i.test(message);
}

function frameworksRecordingMatchesStream(
  asset: LivepeerAssetSummary,
  streamId: string,
): boolean {
  const assetStreamId = asset.source?.streamId;
  if (!assetStreamId) {
    return false;
  }
  return (
    toFrameworksStreamNodeId(assetStreamId) === toFrameworksStreamNodeId(streamId)
  );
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

export type PersistRecordingAssetOptions = {
  provenance?: RecordingCatalogProvenance;
};

export async function persistRecordingAsset(
  asset: LivepeerAssetSummary,
  options?: PersistRecordingAssetOptions,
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

  const provenance =
    options?.provenance ?? recordingCatalogProvenanceForActiveProvider();
  const resolved = await resolveParentStreamIdForRecording(asset, { provenance });
  if (resolved.streamId === null) {
    serverLogger.warn("Could not resolve parent stream for recording asset", {
      assetId,
      reason: resolved.reason,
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
      provenance,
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

    if (provenance === "frameworks-provider") {
      await syncFrameworksRecordingCatalogGate({
        assetId: verified.id,
        playbackId: verified.playbackId,
        parentStream: stream,
      });
    }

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

type RecordingLookupResult =
  | { asset: LivepeerAssetSummary; failure: "none" }
  | { asset: null; failure: "permanent" | "transient" };

async function findRecordingAssetForSession(
  streamId: string,
  session: { id: string },
): Promise<RecordingLookupResult> {
  const sessionLookupId = session.id;
  const isFrameworks = resolveVideoProviderId() === "frameworks";

  let direct: LivepeerAssetSummary | null = null;
  try {
    direct = await getLivepeerAsset(sessionLookupId);
  } catch (err) {
    if (isTransientUpstreamError(err)) {
      return { asset: null, failure: "transient" };
    }
    throw err;
  }

  if (direct && isRecordingAsset(direct)) {
    const phase = direct.status?.phase;
    if (phase === "ready") {
      if (!isFrameworks || frameworksRecordingMatchesStream(direct, streamId)) {
        return { asset: direct, failure: "none" };
      }
    } else if (!phase || phase === "processing") {
      return { asset: null, failure: "transient" };
    }
  }

  let recent: LivepeerAssetSummary[];
  try {
    recent = await listRecentRecordingAssets(30);
  } catch (err) {
    if (isTransientUpstreamError(err)) {
      return { asset: null, failure: "transient" };
    }
    throw err;
  }

  const match = recent.find((asset) => {
    if (!isRecordingAsset(asset) || asset.status?.phase !== "ready") {
      return false;
    }
    if (isFrameworks) {
      return (
        asset.id === sessionLookupId &&
        frameworksRecordingMatchesStream(asset, streamId)
      );
    }
    return asset.source?.sessionId === sessionLookupId;
  });

  if (match) {
    return { asset: match, failure: "none" };
  }
  return { asset: null, failure: "permanent" };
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
  const transientFailures: Array<{ sessionId: string; error: unknown }> = [];

  for (const session of readySessions) {
    try {
      const lookup = await findRecordingAssetForSession(streamId, session);

      if (lookup.failure === "transient") {
        transientFailures.push({
          sessionId: session.id,
          error: new Error("recording_not_ready"),
        });
        continue;
      }

      if (!lookup.asset || !isRecordingAsset(lookup.asset)) {
        serverLogger.warn("Finalize skipped session recording (unmatchable)", {
          streamId,
          sessionId: session.id,
        });
        skipped += 1;
        continue;
      }

      const asset = lookup.asset;
      if (asset.status?.phase && asset.status.phase !== "ready") {
        transientFailures.push({
          sessionId: session.id,
          error: new Error("asset_not_ready"),
        });
        continue;
      }

      const provenance = recordingCatalogProvenanceForActiveProvider();
      const result = await persistRecordingAsset(asset, { provenance });
      if (result.outcome === "persisted") {
        created += 1;
      } else if (isTransientPersistSkipReason(result.reason)) {
        transientFailures.push({
          sessionId: session.id,
          error: new Error(result.reason),
        });
      } else {
        skipped += 1;
      }
    } catch (err) {
      if (err instanceof LivepeerCatalogForbiddenError) {
        skipped += 1;
        serverLogger.warn("Finalize skipped session recording (permanent)", {
          streamId,
          sessionId: session.id,
          message: err.message,
        });
        continue;
      }
      if (err instanceof PlaybackIdBindingConflictError) {
        skipped += 1;
        serverLogger.warn("Finalize skipped session recording (playback conflict)", {
          streamId,
          sessionId: session.id,
        });
        continue;
      }
      serverLogger.error("Failed to finalize session recording (transient)", {
        streamId,
        sessionId: session.id,
        err,
      });
      transientFailures.push({ sessionId: session.id, error: err });
    }
  }

  if (transientFailures.length > 0) {
    const sessionIds = transientFailures.map((f) => f.sessionId).join(", ");
    throw new Error(
      `Finalize stream recordings failed for ${transientFailures.length} session(s): ${sessionIds}`,
    );
  }

  return { created, skipped };
}