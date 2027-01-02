"use server";
import {
  FrameWorksUploadsAssetsUnavailableError,
  requireVideoProviderForUploadsAndAssets,
  requireVodAssetsAdapter,
  isBunnyStreamConfigured,
  VideoProviderNotConfiguredError,
} from "@/lib/video-provider";
import { bunnyAssets } from "@/lib/video-provider/bunny/assets";
import { isVideoAssetId } from "@/lib/video-provider/asset-id";
import { createServiceClient } from "@/lib/sdk/supabase/service";
import { verifyWalletAuthArgs, type WalletAuthArgs } from "@/lib/auth/require-wallet";
import {
  Asset,
  NewAssetFromUrlPayload,
  NewAssetPayload,
} from "livepeer/models/components";
import { serverLogger } from "@/lib/utils/logger";

async function resolveAssetsAdapterForId(
  assetId: string,
  operation: string,
): Promise<{ adapter: ReturnType<typeof requireVodAssetsAdapter>; targetId: string }> {
  if (isVideoAssetId(assetId)) {
    const { data, error } = await createServiceClient()
      .from("video_assets")
      .select("provider, bunny_video_id")
      .eq("asset_id", assetId)
      .maybeSingle();
    if (!error && data) {
      if (data.provider === "bunny") {
        if (!isBunnyStreamConfigured()) {
          throw new VideoProviderNotConfiguredError("bunny");
        }
        return {
          adapter: bunnyAssets,
          targetId: data.bunny_video_id || assetId,
        };
      }
      if (data.provider === "frameworks" || data.provider === "livepeer") {
        return {
          adapter: requireVideoProviderForUploadsAndAssets(operation).assets,
          targetId: assetId,
        };
      }
    }
  }
  return { adapter: requireVodAssetsAdapter(operation), targetId: assetId };
}

// FETCH ALL ASSETS
export const fetchAllAssets = async (options?: {
  limit?: number;
  offset?: number;
}): Promise<{ data: Asset[]; total: number }> => {
  try {
    const limit = options?.limit || 20; // Default to 20 items per page
    const offset = options?.offset || 0;
    
    const response = (await requireVodAssetsAdapter(
      "actions.fetchAllAssets",
    ).getAll()) as {
      data?: Asset[];
    };

    const allAssets = response.data ?? [];
    
    // Implement client-side pagination
    const paginatedData = allAssets.slice(offset, offset + limit);
    
    return {
      data: paginatedData,
      total: allAssets.length,
    };
  } catch (error) {
    if (error instanceof FrameWorksUploadsAssetsUnavailableError) throw error;
    serverLogger.error("Error fetching assets:", error);
    throw new Error(
      `Failed to fetch assets: ${
        error instanceof Error ? error.message : "Unknown error"
      }`
    );
  }
};

// FETCH ASSET BY ID
export const fetchAssetId = async (
  id: string | { queryKey: [unknown, { assetId: string }] }
) => {
  try {
    let assetId: string;

    if (typeof id === "string") {
      // Handle the case where `id` is a string
      assetId = id;
    } else {
      // Handle the case where `id` is an object with a `queryKey` property
      const [, { assetId: queryAssetId }] = id.queryKey;
      assetId = queryAssetId;
    }

    const { adapter, targetId } = await resolveAssetsAdapterForId(
      assetId,
      "actions.fetchAssetId",
    );
    const asset = (await adapter.getById(targetId)) as {
      asset?: Asset;
    } | null;

    return asset;
  } catch (error) {
    if (error instanceof FrameWorksUploadsAssetsUnavailableError) throw error;
    const errorMessage =
      error instanceof Error
        ? error.message
        : "Fetch asset by ID failed, unknown error occurred";
    throw new Error(`Failed to fetch asset by ID: ${errorMessage}`);
  }
};

// UPDATE ASSET BY ID
export const updateAsset = async (
  id: string | { queryKey: [unknown, { assetId: string }] },
  data: any
) => {
  try {
    let assetId: string;

    if (typeof id === "string") {
      // Handle the case where `id` is a string
      assetId = id;
    } else {
      // Handle the case where `id` is an object with a `queryKey` property
      const [, { assetId: queryAssetId }] = id.queryKey;
      assetId = queryAssetId;
    }

    const asset = await requireVideoProviderForUploadsAndAssets(
      "actions.updateAsset",
    ).assets.update(data, assetId);

    return asset;
  } catch (error: unknown) {
    if (error instanceof FrameWorksUploadsAssetsUnavailableError) throw error;
    const errorMessage =
      error instanceof Error
        ? error.message
        : "Update asset ailed, unknown error occurred";
    throw new Error(`Failed to update asset: ${errorMessage}`);
  }
};

// CREATE ASSET
export const createAsset = async (data: NewAssetPayload) => {
  try {
    const asset = await requireVideoProviderForUploadsAndAssets(
      "actions.createAsset",
    ).assets.create(data);
    return [asset];
  } catch (error: unknown) {
    if (error instanceof FrameWorksUploadsAssetsUnavailableError) throw error;
    const errorMessage =
      error instanceof Error ? error.message : "Unknown error occurred";
    throw new Error(`Failed to create asset: ${errorMessage}`);
  }
};

// CREATE ASSET VIA URL
export const createViaUrl = async (data: NewAssetFromUrlPayload) => {
  try {
    const asset = await requireVideoProviderForUploadsAndAssets(
      "actions.createViaUrl",
    ).assets.createViaUrl(data);
    return [asset];
  } catch (error: unknown) {
    if (error instanceof FrameWorksUploadsAssetsUnavailableError) throw error;
    const errorMessage =
      error instanceof Error ? error.message : "Unknown error occurred";
    throw new Error(`Error creating url: ${errorMessage}`);
  }
};

// DELETE ASSET BY ID
export const deleteAsset = async (
  id: string | { queryKey: [unknown, { assetId: string }] },
  auth: WalletAuthArgs,
) => {
  try {
    const { address } = await verifyWalletAuthArgs(auth);

    let assetId: string;

    if (typeof id === "object") {
      // Handle the case where `id` is an object with a `queryKey` property
      const [, { assetId: queryAssetId }] = id.queryKey;
      assetId = queryAssetId;
    } else {
      // Handle the case where `id` is a string
      assetId = id;
    }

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

    let lookupAssetId = assetId;
    if (videoRow) {
      if (videoRow.creator_id?.toLowerCase() !== address.toLowerCase()) {
        throw new Error("Asset ownership authorization failed");
      }
      lookupAssetId = videoRow.asset_id || assetId;
    } else {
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
      const sessionOwner =
        bunnySession?.creator_id?.toLowerCase() ??
        fwSession?.creator_id?.toLowerCase();
      if (!sessionOwner || sessionOwner !== address.toLowerCase()) {
        throw new Error("Asset ownership authorization failed");
      }
    }

    const { adapter, targetId } = await resolveAssetsAdapterForId(
      lookupAssetId,
      "actions.deleteAsset",
    );
    await adapter.delete(targetId);
    return { assetId, deleted: true };
  } catch (error) {
    if (error instanceof FrameWorksUploadsAssetsUnavailableError) throw error;
    const errorMessage =
      error instanceof Error
        ? error.message
        : "Delete asset failed, unknown error occurred";
    throw new Error(`Failed to delete asset: ${errorMessage}`);
  }
};
