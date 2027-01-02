import type { VideoProvider } from "../interface";
import type { AssetSummary } from "../types";
import { bunnyStreamApiKey, bunnyStreamLibraryId } from "../config";
import { VideoProviderNotConfiguredError } from "../errors";
import {
  createBunnyVideo,
  deleteBunnyVideo,
  getBunnyVideo,
  listBunnyVideos,
  mapBunnyVideoToAssetSummary,
} from "./api";
import { signBunnyTusUpload } from "./signing";

export const BUNNY_TUS_ENDPOINT = "https://video.bunnycdn.com/tusupload";

type CreateBunnyBody = {
  name?: string;
  filename?: string;
};

export const bunnyAssets: VideoProvider["assets"] = {
  get: async (assetId: string): Promise<AssetSummary | null> => {
    const video = await getBunnyVideo(assetId);
    return video ? mapBunnyVideoToAssetSummary(video) : null;
  },

  listRecentRecordings: async (): Promise<AssetSummary[]> => {
    return [];
  },

  getAll: async (): Promise<unknown> => {
    const res = await listBunnyVideos(1, 50);
    return {
      data: (res.items ?? []).map((video) => mapBunnyVideoToAssetSummary(video)),
    };
  },

  getById: async (assetId: string): Promise<unknown> => {
    const video = await getBunnyVideo(assetId);
    return video ? { asset: mapBunnyVideoToAssetSummary(video) } : null;
  },

  create: async (body: unknown): Promise<unknown> => {
    const libraryId = bunnyStreamLibraryId();
    const apiKey = bunnyStreamApiKey();
    if (!libraryId || !apiKey) {
      throw new VideoProviderNotConfiguredError("bunny");
    }

    const payload = (body ?? {}) as CreateBunnyBody;
    const title = payload.name?.trim() || payload.filename?.trim() || "Untitled video";

    const video = await createBunnyVideo(title);
    const tusHeaders = signBunnyTusUpload({
      libraryId,
      apiKey,
      videoId: video.guid,
    });

    return {
      data: {
        asset: {
          id: video.guid,
          playbackId: video.guid,
          status: { phase: "waiting" },
          name: title,
        },
        tusEndpoint: BUNNY_TUS_ENDPOINT,
        tusHeaders,
        vodProvider: "bunny",
      },
    };
  },

  update: async (): Promise<unknown> => {
    throw new Error("Bunny Stream metadata update is not exposed on VideoProvider yet");
  },

  createViaUrl: async (): Promise<unknown> => {
    throw new Error("Bunny Stream URL imports are disabled; use direct TUS upload");
  },

  delete: async (assetId: string): Promise<void> => {
    await deleteBunnyVideo(assetId);
  },
};
