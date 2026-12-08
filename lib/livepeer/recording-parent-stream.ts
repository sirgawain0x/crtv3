import "server-only";

import { getLivepeerSessionOrNull } from "@/lib/livepeer/studio-session";
import type { LivepeerAssetSummary } from "@/lib/livepeer/studio-api";
import type { RecordingCatalogProvenance } from "@/lib/video-assets/recording-catalog-provenance";

export type ResolveRecordingParentStreamResult =
  | { streamId: string; source: "recording_session" | "frameworks_stream_id" }
  | { streamId: null; reason: string };

export type ResolveRecordingParentStreamOptions = {
  provenance?: RecordingCatalogProvenance;
};

/**
 * `asset.ready` webhooks often omit top-level streamId; Livepeer recording assets carry only
 * `{ type: "recording", sessionId }` (api/studio.yaml). Resolve parent stream via Session.parentId.
 */
export async function resolveParentStreamIdForRecording(
  asset: LivepeerAssetSummary,
  options?: ResolveRecordingParentStreamOptions,
): Promise<ResolveRecordingParentStreamResult> {
  if (asset.source?.type !== "recording") {
    return { streamId: null, reason: "not_a_recording_asset" };
  }

  const provenance = options?.provenance ?? "livepeer-studio";

  if (
    provenance === "frameworks-provider" &&
    asset.source.streamId?.trim()
  ) {
    return {
      streamId: asset.source.streamId.trim(),
      source: "frameworks_stream_id",
    };
  }

  const sessionId = asset.source.sessionId;
  if (!sessionId) {
    return { streamId: null, reason: "recording_missing_session_id" };
  }

  const session = await getLivepeerSessionOrNull(sessionId);
  if (!session) {
    return { streamId: null, reason: "livepeer_session_not_found" };
  }

  const parentId = session.parentId;
  if (!parentId) {
    return { streamId: null, reason: "session_missing_parent_stream_id" };
  }

  return { streamId: parentId, source: "recording_session" };
}