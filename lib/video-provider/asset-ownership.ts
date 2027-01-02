import { createServiceClient } from "@/lib/sdk/supabase/service";
import { verifyWalletAuthArgs, type WalletAuthArgs } from "@/lib/auth/require-wallet";
import { isVideoAssetId } from "./asset-id";
import { bunnyAssets } from "./bunny/assets";
import {
  isBunnyStreamConfigured,
  requireProviderAssetsForId,
  requireVideoProviderForUploadsAndAssets,
  requireVodAssetsAdapter,
  VideoProviderNotConfiguredError,
} from "./index";

export type OwnedVideoAssetRow = {
  id: number;
  asset_id: string;
  creator_id: string | null;
  provider: string | null;
  bunny_video_id: string | null;
};

type AssetsAdapter = ReturnType<typeof requireVodAssetsAdapter>;

function resolveAdapterFromProvider(
  provider: string | null | undefined,
  assetId: string,
  bunnyVideoId: string | null | undefined,
  operation: string,
): { adapter: AssetsAdapter; targetId: string } {
  if (provider === "bunny") {
    if (!isBunnyStreamConfigured()) {
      throw new VideoProviderNotConfiguredError("bunny");
    }
    return {
      adapter: bunnyAssets,
      targetId: bunnyVideoId || assetId,
    };
  }
  if (provider === "frameworks") {
    return {
      adapter: requireProviderAssetsForId("frameworks", operation),
      targetId: assetId,
    };
  }
  if (provider === "livepeer") {
    return {
      adapter: requireProviderAssetsForId("livepeer", operation),
      targetId: assetId,
    };
  }
  // Existing catalog rows with provider = NULL follow the active VIDEO_PROVIDER
  // rather than VOD_PROVIDER so enabling Bunny does not misroute unmigrated rows.
  return {
    adapter: requireVideoProviderForUploadsAndAssets(operation).assets,
    targetId: assetId,
  };
}

/**
 * Resolve the active assets adapter and upstream video ID for a catalog asset,
 * strictly honoring `video_assets.provider` (ignoring any retained `bunny_video_id`
 * when a row has been rolled back to FrameWorks or Livepeer).
 */
export async function resolveAssetsAdapterForId(
  assetId: string,
  operation: string,
): Promise<{ adapter: AssetsAdapter; targetId: string }> {
  if (isVideoAssetId(assetId)) {
    const { data, error } = await createServiceClient()
      .from("video_assets")
      .select("provider, bunny_video_id")
      .eq("asset_id", assetId)
      .maybeSingle();
    if (!error && data) {
      return resolveAdapterFromProvider(
        data.provider,
        assetId,
        data.bunny_video_id,
        operation,
      );
    }
  }
  return { adapter: requireVodAssetsAdapter(operation), targetId: assetId };
}

/**
 * Verify creator-wallet ownership for an asset deletion and resolve the active
 * provider adapter and upstream ID. Fails closed if auth is missing/invalid or
 * if no matching ownership record exists.
 */
export async function authorizeOwnedAssetDeletion(
  assetId: string,
  auth: WalletAuthArgs | undefined,
  operation: string,
  opts?: { requireVideoAssetRow?: boolean },
): Promise<{
  address: string;
  videoRow: OwnedVideoAssetRow | null;
  adapter: AssetsAdapter;
  targetId: string;
}> {
  if (!auth) {
    throw new Error("Wallet authorization is required to delete this asset");
  }
  const { address } = await verifyWalletAuthArgs(auth);

  if (!assetId || !isVideoAssetId(assetId)) {
    throw new Error("Invalid asset ID");
  }

  const db = createServiceClient();
  const { data: videoRow, error: videoLookupError } = await db
    .from("video_assets")
    .select("id, asset_id, creator_id, provider, bunny_video_id")
    .or(`asset_id.eq.${assetId},bunny_video_id.eq.${assetId}`)
    .maybeSingle();

  if (videoLookupError) {
    throw new Error("Asset ownership verification unavailable");
  }

  if (videoRow) {
    const row = videoRow as OwnedVideoAssetRow;
    if (row.creator_id?.toLowerCase() !== address.toLowerCase()) {
      throw new Error("Asset ownership authorization failed");
    }
    const { adapter, targetId } = resolveAdapterFromProvider(
      row.provider,
      row.asset_id || assetId,
      row.bunny_video_id,
      operation,
    );
    return { address, videoRow: row, adapter, targetId };
  }

  if (opts?.requireVideoAssetRow) {
    throw new Error("Asset not found");
  }

  const [{ data: bunnySession }, { data: fwSession }] = await Promise.all([
    db
      .from("bunny_upload_sessions")
      .select("creator_id")
      .eq("bunny_video_id", assetId)
      .maybeSingle(),
    db
      .from("frameworks_vod_access")
      .select("creator_id")
      .eq("asset_id", assetId)
      .maybeSingle(),
  ]);

  if (bunnySession?.creator_id?.toLowerCase() === address.toLowerCase()) {
    if (!isBunnyStreamConfigured()) {
      throw new VideoProviderNotConfiguredError("bunny");
    }
    return { address, videoRow: null, adapter: bunnyAssets, targetId: assetId };
  }

  if (fwSession?.creator_id?.toLowerCase() === address.toLowerCase()) {
    return {
      address,
      videoRow: null,
      adapter: requireVideoProviderForUploadsAndAssets(operation).assets,
      targetId: assetId,
    };
  }

  throw new Error("Asset ownership authorization failed");
}
