import "server-only";

import { createServiceClient } from "@/lib/sdk/supabase/service";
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

function mergedVideoGate(
  video: GateRow,
  access: GateRow,
): { requires_metoken: boolean; metoken_price: number | null } {
  const requires =
    Boolean(video.requires_metoken) || Boolean(access.requires_metoken);
  if (!requires) {
    return { requires_metoken: false, metoken_price: null };
  }
  const videoPrice = numericPrice(video.metoken_price);
  const accessPrice = numericPrice(access.metoken_price);
  if (videoPrice != null && (accessPrice == null || accessPrice === 0)) {
    return { requires_metoken: true, metoken_price: videoPrice };
  }
  if (
    videoPrice != null &&
    accessPrice != null &&
    accessPrice < videoPrice
  ) {
    return { requires_metoken: true, metoken_price: videoPrice };
  }
  return {
    requires_metoken: true,
    metoken_price: accessPrice ?? videoPrice,
  };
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

  const initialGate = mergeFrameworksRecordingGate(existingVideo, parentStream);

  const { data: existingAccess, error: accessReadError } = await supabase
    .from("frameworks_vod_access")
    .select("asset_id, playback_id, creator_id, status, requires_metoken, metoken_price")
    .eq("asset_id", assetId)
    .maybeSingle();
  if (accessReadError) {
    throw new Error("Could not load frameworks_vod_access for gate sync");
  }

  if (!existingAccess) {
    const { error: insertError } = await supabase.from("frameworks_vod_access").insert({
      asset_id: assetId,
      playback_id: playbackId,
      creator_id: creatorId,
      status: existingVideo?.status ?? "published",
      requires_metoken: initialGate.requires_metoken,
      metoken_price: initialGate.metoken_price,
    });
    if (insertError) {
      throw new Error("Could not register frameworks_vod_access for recording");
    }
  } else if (
    existingAccess.playback_id !== playbackId ||
    existingAccess.creator_id?.toLowerCase() !== creatorId
  ) {
    throw new Error("Recording playback authority conflict");
  }

  const { data: access, error: accessReloadError } = await supabase
    .from("frameworks_vod_access")
    .select("requires_metoken, metoken_price, status")
    .eq("asset_id", assetId)
    .single();
  if (accessReloadError || !access) {
    throw new Error("Protected playback authority unavailable after gate sync");
  }

  const videoGate = mergedVideoGate(existingVideo ?? { requires_metoken: false }, {
    requires_metoken: Boolean(access.requires_metoken) || initialGate.requires_metoken,
    metoken_price: access.metoken_price ?? initialGate.metoken_price,
  });

  const { error: updateVideoError } = await supabase
    .from("video_assets")
    .update({
      provider: "frameworks",
      frameworks_asset_id: assetId,
      frameworks_playback_id: playbackId,
      requires_metoken: videoGate.requires_metoken,
      metoken_price: videoGate.metoken_price,
    })
    .eq("asset_id", assetId)
    .eq("playback_id", playbackId)
    .eq("creator_id", creatorId);

  if (updateVideoError) {
    throw new Error("Could not update recording gate on video_assets");
  }

  const accessGate = mergeFrameworksRecordingGate(access, parentStream);
  if (
    Boolean(access.requires_metoken) !== accessGate.requires_metoken ||
    numericPrice(access.metoken_price) !== accessGate.metoken_price
  ) {
    const { error: accessUpdateError } = await supabase
      .from("frameworks_vod_access")
      .update({
        requires_metoken: accessGate.requires_metoken,
        metoken_price: accessGate.metoken_price,
      })
      .eq("asset_id", assetId);
    if (accessUpdateError) {
      throw new Error("Could not update frameworks_vod_access gate");
    }
  }
}