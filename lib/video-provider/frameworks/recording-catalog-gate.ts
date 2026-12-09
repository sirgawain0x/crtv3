import "server-only";

import { createServiceClient } from "@/lib/sdk/supabase/service";
import { isPostgresUniqueViolation } from "@/lib/video-assets/catalog-errors";
import { secureFrameworksVod } from "@/lib/video-provider/frameworks/vod-policy";

export type FrameworksRecordingParentStream = {
  creator_id: string;
  playback_id: string;
  requires_metoken?: boolean | null;
  metoken_price?: number | string | null;
};

type GateRow = {
  requires_metoken?: boolean | null;
  metoken_price?: number | string | null;
};

function numericPrice(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === "string" ? Number(value) : value;
  return Number.isFinite(n) ? n : null;
}

/** Mirrors process_frameworks_webhook recording.ready gate merge (no relaxation on repeat). */
export function mergeFrameworksRecordingGate(
  existing: GateRow | null,
  parentStream: FrameworksRecordingParentStream,
): { requires_metoken: boolean; metoken_price: number | null } {
  const gateRequires =
    Boolean(existing?.requires_metoken) || Boolean(parentStream.requires_metoken);
  if (!gateRequires) {
    return { requires_metoken: false, metoken_price: null };
  }
  const existingPrice = numericPrice(existing?.metoken_price) ?? 0;
  const streamPrice = numericPrice(parentStream.metoken_price) ?? 0;
  const greatest = Math.max(existingPrice, streamPrice);
  if (greatest > 0) {
    return { requires_metoken: true, metoken_price: greatest };
  }
  const fallback =
    numericPrice(parentStream.metoken_price) ?? numericPrice(existing?.metoken_price);
  return { requires_metoken: true, metoken_price: fallback };
}

function parentStreamAsGate(
  parentStream: FrameworksRecordingParentStream,
): GateRow {
  return {
    requires_metoken: parentStream.requires_metoken,
    metoken_price: parentStream.metoken_price,
  };
}

/** Strictest gate from parent stream, video_assets, and frameworks_vod_access (never relaxes). */
export function strictestRecordingGateFromSources(
  parentStream: FrameworksRecordingParentStream,
  existingVideo: GateRow | null,
  accessRow: GateRow | null,
): { requires_metoken: boolean; metoken_price: number | null } {
  const combined = combineExistingGate(
    combineExistingGate(existingVideo, accessRow),
    parentStreamAsGate(parentStream),
  );
  return mergeFrameworksRecordingGate(combined, parentStream);
}

function combineExistingGate(
  video: GateRow | null,
  access: GateRow | null,
): GateRow | null {
  if (!video && !access) {
    return null;
  }
  const requires = Boolean(video?.requires_metoken) || Boolean(access?.requires_metoken);
  if (!requires) {
    return { requires_metoken: false, metoken_price: null };
  }
  const videoPrice = numericPrice(video?.metoken_price) ?? 0;
  const accessPrice = numericPrice(access?.metoken_price) ?? 0;
  const greatest = Math.max(videoPrice, accessPrice);
  if (greatest > 0) {
    return { requires_metoken: true, metoken_price: greatest };
  }
  return {
    requires_metoken: true,
    metoken_price: numericPrice(video?.metoken_price) ?? numericPrice(access?.metoken_price),
  };
}

async function loadAccessRow(supabase: ReturnType<typeof createServiceClient>, assetId: string) {
  const { data, error } = await supabase
    .from("frameworks_vod_access")
    .select("asset_id, playback_id, creator_id, status, requires_metoken, metoken_price")
    .eq("asset_id", assetId)
    .maybeSingle();
  if (error) {
    throw new Error("Could not load frameworks_vod_access for gate sync");
  }
  return data;
}

async function insertFrameworksVodAccessRow(params: {
  supabase: ReturnType<typeof createServiceClient>;
  assetId: string;
  playbackId: string;
  creatorId: string;
  status: string;
  gate: { requires_metoken: boolean; metoken_price: number | null };
}): Promise<void> {
  const { supabase, assetId, playbackId, creatorId, status, gate } = params;

  const { error: insertError } = await supabase.from("frameworks_vod_access").insert({
    asset_id: assetId,
    playback_id: playbackId,
    creator_id: creatorId,
    status,
    requires_metoken: gate.requires_metoken,
    metoken_price: gate.metoken_price,
  });

  if (!insertError) {
    return;
  }

  if (isPostgresUniqueViolation(insertError)) {
    const raced = await loadAccessRow(supabase, assetId);
    if (
      !raced ||
      raced.playback_id !== playbackId ||
      raced.creator_id?.toLowerCase() !== creatorId
    ) {
      throw new Error("Recording playback authority conflict");
    }
    return;
  }

  throw new Error("Could not register frameworks_vod_access for recording");
}

/**
 * Secures VOD playback and syncs requires_metoken / metoken_price (video_assets + frameworks_vod_access).
 * Shared by stream.idle finalize persistence and recording.ready webhook handling.
 */
export async function syncFrameworksRecordingCatalogGate(params: {
  assetId: string;
  playbackId: string;
  parentStream: FrameworksRecordingParentStream;
}): Promise<void> {
  const { assetId, playbackId, parentStream } = params;
  await secureFrameworksVod(assetId, playbackId);

  const supabase = createServiceClient();
  const creatorId = parentStream.creator_id.toLowerCase();

  const { data: existingVideo, error: videoError } = await supabase
    .from("video_assets")
    .select("requires_metoken, metoken_price, status")
    .eq("asset_id", assetId)
    .maybeSingle();
  if (videoError) {
    throw new Error("Could not load recording video row for gate sync");
  }

  const existingAccess = await loadAccessRow(supabase, assetId);
  if (
    existingAccess &&
    (existingAccess.playback_id !== playbackId ||
      existingAccess.creator_id?.toLowerCase() !== creatorId)
  ) {
    throw new Error("Recording playback authority conflict");
  }

  const initialGate = mergeFrameworksRecordingGate(
    combineExistingGate(existingVideo, existingAccess),
    parentStream,
  );

  if (!existingAccess) {
    await insertFrameworksVodAccessRow({
      supabase,
      assetId,
      playbackId,
      creatorId,
      status: existingVideo?.status ?? "published",
      gate: initialGate,
    });
  }

  const accessRow = await loadAccessRow(supabase, assetId);
  if (
    !accessRow ||
    accessRow.playback_id !== playbackId ||
    accessRow.creator_id?.toLowerCase() !== creatorId
  ) {
    throw new Error("Protected playback authority unavailable after gate sync");
  }

  const gateForSync = strictestRecordingGateFromSources(
    parentStream,
    existingVideo,
    accessRow,
  );

  const { error: updateAccessError } = await supabase
    .from("frameworks_vod_access")
    .update({
      requires_metoken: gateForSync.requires_metoken,
      metoken_price: gateForSync.metoken_price,
    })
    .eq("asset_id", assetId)
    .eq("playback_id", playbackId)
    .eq("creator_id", creatorId);

  if (updateAccessError) {
    throw new Error("Could not update frameworks_vod_access gate");
  }

  const { error: updateVideoError } = await supabase
    .from("video_assets")
    .update({
      provider: "frameworks",
      frameworks_asset_id: assetId,
      frameworks_playback_id: playbackId,
      requires_metoken: gateForSync.requires_metoken,
      metoken_price: gateForSync.metoken_price,
    })
    .eq("asset_id", assetId)
    .eq("playback_id", playbackId)
    .eq("creator_id", creatorId);

  if (updateVideoError) {
    throw new Error("Could not update recording gate on video_assets");
  }
}