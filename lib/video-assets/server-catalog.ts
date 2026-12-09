import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/sdk/supabase/service";
import { resolveVideoProviderId } from "@/lib/video-provider/config";
import { isVideoAssetId } from "@/lib/video-provider/asset-id";
import {
  isPostgresUniqueViolation,
  PlaybackIdBindingConflictError,
} from "@/lib/video-assets/catalog-errors";

export interface CreateClipVideoAssetParams {
  assetId: string;
  playbackId: string;
  playbackUrl?: string | null;
  thumbnailUrl?: string | null;
  name?: string | null;
  parentPlaybackId: string;
  parentStoryIpId?: string | null;
  clipStartMs: number;
  clipEndMs: number;
  clipperAddress: string;
}

export interface CreateLivestreamVideoAssetParams {
  assetId: string;
  playbackId: string;
  creatorId: string;
  parentPlaybackId: string;
  title?: string | null;
  thumbnailUrl?: string | null;
  durationSec?: number | null;
  sessionId?: string | null;
}

/** Defense in depth before unique index is applied in production. */
async function assertPlaybackIdBindingAvailable(
  supabase: SupabaseClient,
  playbackId: string,
  assetId: string,
): Promise<void> {
  const { data, error } = await supabase
    .from("video_assets")
    .select("asset_id")
    .eq("playback_id", playbackId)
    .limit(2);

  if (error) {
    throw new Error("Could not verify playback binding");
  }

  if (data?.some((row) => row.asset_id !== assetId)) {
    throw new PlaybackIdBindingConflictError();
  }
}

async function resolvePlaybackBindingConflict(
  supabase: SupabaseClient,
  playbackId: string,
  assetId: string,
) {
  const { data, error } = await supabase
    .from("video_assets")
    .select("*")
    .eq("playback_id", playbackId)
    .limit(2);

  if (error) {
    throw new Error("Could not verify playback binding");
  }

  if (data && data.length > 1) {
    throw new PlaybackIdBindingConflictError();
  }

  if (data?.length === 1 && data[0].asset_id === assetId) {
    return data[0];
  }

  throw new PlaybackIdBindingConflictError();
}

async function insertVideoAssetRow(
  supabase: SupabaseClient,
  payload: Record<string, unknown>,
  assetId: string,
  playbackId: string,
) {
  const { data, error } = await supabase
    .from("video_assets")
    .insert(payload)
    .select()
    .single();

  if (!error) {
    return data;
  }

  if (isPostgresUniqueViolation(error)) {
    const { data: byAsset, error: byAssetError } = await supabase
      .from("video_assets")
      .select("*")
      .eq("asset_id", assetId)
      .maybeSingle();

    if (!byAssetError && byAsset) {
      if (byAsset.playback_id !== playbackId) {
        throw new PlaybackIdBindingConflictError(
          "Playback ID does not match existing asset binding",
        );
      }
      return byAsset;
    }

    const recovered = await resolvePlaybackBindingConflict(
      supabase,
      playbackId,
      assetId,
    );
    if (recovered) {
      return recovered;
    }
  }

  throw new Error(`Failed to create video asset: ${error.message}`);
}

export async function createLivestreamVideoAsset(
  params: CreateLivestreamVideoAssetParams,
) {
  if (!isVideoAssetId(params.assetId) || !isVideoAssetId(params.playbackId)) {
    throw new Error("Invalid livestream asset identity");
  }

  const supabase = createServiceClient();

  const { data: existing, error: existingError } = await supabase
    .from("video_assets")
    .select("*")
    .eq("asset_id", params.assetId)
    .maybeSingle();

  if (existingError) {
    throw new Error(`Failed to verify livestream video asset: ${existingError.message}`);
  }
  if (existing) {
    if (existing.playback_id !== params.playbackId) {
      throw new PlaybackIdBindingConflictError(
        "Playback ID does not match existing asset binding",
      );
    }
    return existing;
  }

  const sessionSuffix = params.sessionId?.slice(0, 8);
  const defaultTitle = sessionSuffix
    ? `Livestream recording ${sessionSuffix}`
    : `Livestream recording ${new Date().toISOString().slice(0, 10)}`;
  const title = params.title?.trim() || defaultTitle;

  await assertPlaybackIdBindingAvailable(supabase, params.playbackId, params.assetId);

  return insertVideoAssetRow(
    supabase,
    {
      title,
      asset_id: params.assetId,
      playback_id: params.playbackId,
      category: "livestream",
      location: "",
      description: null,
      creator_id: params.creatorId.toLowerCase(),
      status: "published",
      duration: params.durationSec ?? null,
      views_count: 0,
      likes_count: 0,
      is_minted: false,
      current_supply: 0,
      thumbnail_url: params.thumbnailUrl ?? null,
      source_type: "Livestream",
      parent_playback_id: params.parentPlaybackId,
    },
    params.assetId,
    params.playbackId,
  );
}

export async function createClipVideoAsset(params: CreateClipVideoAssetParams) {
  if (resolveVideoProviderId() === "frameworks") {
    throw new Error(
      "FrameWorks clips must be registered through protected clip authority",
    );
  }

  if (!isVideoAssetId(params.assetId) || !isVideoAssetId(params.playbackId)) {
    throw new Error("Invalid clip asset identity");
  }

  const supabase = createServiceClient();

  const { data: existing, error: existingError } = await supabase
    .from("video_assets")
    .select("*")
    .eq("asset_id", params.assetId)
    .maybeSingle();

  if (existingError) {
    throw new Error(`Failed to verify clip video asset: ${existingError.message}`);
  }
  if (existing) {
    if (existing.playback_id !== params.playbackId) {
      throw new PlaybackIdBindingConflictError(
        "Playback ID does not match existing asset binding",
      );
    }
    return existing;
  }

  const title =
    params.name?.trim() || `Clip of ${params.parentPlaybackId.slice(0, 8)}`;
  const durationSec = Math.max(
    0,
    Math.round((params.clipEndMs - params.clipStartMs) / 1000),
  );

  await assertPlaybackIdBindingAvailable(supabase, params.playbackId, params.assetId);

  return insertVideoAssetRow(
    supabase,
    {
      title,
      asset_id: params.assetId,
      playback_id: params.playbackId,
      category: "clip",
      location: "",
      description: null,
      creator_id: params.clipperAddress.toLowerCase(),
      status: "draft",
      duration: durationSec,
      views_count: 0,
      likes_count: 0,
      is_minted: false,
      current_supply: 0,
      thumbnail_url: params.thumbnailUrl ?? null,
      source_type: "Clip",
      parent_playback_id: params.parentPlaybackId,
      parent_story_ip_id: params.parentStoryIpId ?? null,
      clip_start_ms: params.clipStartMs,
      clip_end_ms: params.clipEndMs,
      clipper_address: params.clipperAddress.toLowerCase(),
    },
    params.assetId,
    params.playbackId,
  );
}