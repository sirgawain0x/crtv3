import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyWalletAuthArgs: vi.fn(),
  videoMaybeSingle: vi.fn(),
  bunnySessionMaybeSingle: vi.fn(),
  bunnySessionInsert: vi.fn(),
  fwSessionMaybeSingle: vi.fn(),
  bunnyGetById: vi.fn(),
  bunnyCreate: vi.fn(),
  bunnyDelete: vi.fn(),
  fwGetById: vi.fn(),
  fwDelete: vi.fn(),
  livepeerGetById: vi.fn(),
  livepeerDelete: vi.fn(),
  providerGetById: vi.fn(),
  providerDelete: vi.fn(),
}));

vi.mock("@/lib/auth/require-wallet", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/require-wallet")>(
    "@/lib/auth/require-wallet",
  );
  return {
    ...actual,
    verifyWalletAuthArgs: (...args: unknown[]) => mocks.verifyWalletAuthArgs(...args),
  };
});

vi.mock("@/lib/video-provider/upload-session-auth", () => ({
  requireUploadCreatorWallet: async (auth: unknown) => {
    const res = await mocks.verifyWalletAuthArgs(auth);
    return res.address;
  },
  maybeMintUploadSessionTicket: () => undefined,
  requireUploadSessionAbort: vi.fn(),
  requireUploadSessionOwner: vi.fn(),
}));

vi.mock("@/lib/video-provider/bunny/assets", () => ({
  bunnyAssets: {
    getById: (...args: unknown[]) => mocks.bunnyGetById(...args),
    create: (...args: unknown[]) => mocks.bunnyCreate(...args),
    delete: (...args: unknown[]) => mocks.bunnyDelete(...args),
  },
}));

vi.mock("@/lib/video-provider", async () => {
  const actual = await vi.importActual<typeof import("@/lib/video-provider")>(
    "@/lib/video-provider",
  );
  return {
    ...actual,
    requireProviderAssetsForId: (id: string) => ({
      getById: (...args: unknown[]) =>
        id === "frameworks" ? mocks.fwGetById(...args) : mocks.livepeerGetById(...args),
      delete: (...args: unknown[]) =>
        id === "frameworks" ? mocks.fwDelete(...args) : mocks.livepeerDelete(...args),
    }),
    requireVideoProviderForUploadsAndAssets: () => ({
      assets: {
        getById: (...args: unknown[]) => mocks.providerGetById(...args),
        delete: (...args: unknown[]) => mocks.providerDelete(...args),
      },
    }),
    requireVodAssetsAdapter: () => ({
      getById: (...args: unknown[]) => mocks.bunnyGetById(...args),
      create: (...args: unknown[]) => mocks.bunnyCreate(...args),
      delete: (...args: unknown[]) => mocks.bunnyDelete(...args),
    }),
  };
});

vi.mock("@/lib/sdk/supabase/service", () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      if (table === "video_assets") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: mocks.videoMaybeSingle }),
            or: () => ({ maybeSingle: mocks.videoMaybeSingle }),
          }),
        };
      }
      if (table === "bunny_upload_sessions") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: mocks.bunnySessionMaybeSingle }),
          }),
          insert: (...args: unknown[]) => mocks.bunnySessionInsert(...args),
        };
      }
      if (table === "frameworks_vod_access") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: mocks.fwSessionMaybeSingle }),
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  }),
}));

import { fetchAssetId, deleteAsset } from "./actions";
import { getLivepeerAsset, getLivepeerUploadUrl } from "./assetUploadActions";

const CREATOR = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const AUTH = { address: CREATOR, signature: "0xsig", timestamp: 12345 };

describe("Bunny provider rollback & ownership in asset actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("VOD_PROVIDER", "bunny");
    vi.stubEnv("VIDEO_PROVIDER", "frameworks");
    vi.stubEnv("BUNNY_STREAM_LIBRARY_ID", "777");
    vi.stubEnv("BUNNY_STREAM_API_KEY", "secret");
    vi.stubEnv("BUNNY_STREAM_CDN_HOSTNAME", "vz-demo.b-cdn.net");
    mocks.verifyWalletAuthArgs.mockResolvedValue({ address: CREATOR });
    mocks.bunnySessionInsert.mockResolvedValue({ error: null });
    mocks.bunnyGetById.mockResolvedValue({ asset: { id: "bunny-guid-1" } });
    mocks.fwGetById.mockResolvedValue({ asset: { id: "fw-asset-1" } });
    mocks.livepeerGetById.mockResolvedValue({ asset: { id: "lp-asset-1" } });
    mocks.providerGetById.mockResolvedValue({ asset: { id: "fw-asset-1" } });
    mocks.bunnyDelete.mockResolvedValue(undefined);
    mocks.fwDelete.mockResolvedValue(undefined);
    mocks.livepeerDelete.mockResolvedValue(undefined);
    mocks.providerDelete.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("honors active provider='frameworks' in both fetchAssetId and getLivepeerAsset even when bunny_video_id is retained", async () => {
    mocks.videoMaybeSingle.mockResolvedValue({
      data: {
        provider: "frameworks",
        bunny_video_id: "retained-bunny-guid",
      },
      error: null,
    });

    const fetched = await fetchAssetId("fw-asset-1");
    expect(fetched).toEqual({ asset: { id: "fw-asset-1" } });
    expect(mocks.fwGetById).toHaveBeenCalledWith("fw-asset-1");
    expect(mocks.bunnyGetById).not.toHaveBeenCalled();

    const fetchedUpload = await getLivepeerAsset("fw-asset-1");
    expect(fetchedUpload).toEqual({ id: "fw-asset-1" });
    expect(mocks.fwGetById).toHaveBeenCalledTimes(2);
    expect(mocks.bunnyGetById).not.toHaveBeenCalled();
  });

  it("routes legacy provider='livepeer' rows to actual Livepeer for fetchAssetId, getLivepeerAsset, and deleteAsset", async () => {
    mocks.videoMaybeSingle.mockResolvedValue({
      data: {
        id: 180,
        asset_id: "084004dd-e1dd-459a-a4a3-a72ad073f8cd",
        creator_id: CREATOR,
        provider: "livepeer",
        bunny_video_id: "retained-bunny-guid",
      },
      error: null,
    });

    await expect(
      fetchAssetId("084004dd-e1dd-459a-a4a3-a72ad073f8cd"),
    ).resolves.toEqual({ asset: { id: "lp-asset-1" } });
    expect(mocks.livepeerGetById).toHaveBeenCalledWith(
      "084004dd-e1dd-459a-a4a3-a72ad073f8cd",
    );
    expect(mocks.fwGetById).not.toHaveBeenCalled();
    expect(mocks.bunnyGetById).not.toHaveBeenCalled();

    await expect(
      getLivepeerAsset("084004dd-e1dd-459a-a4a3-a72ad073f8cd"),
    ).resolves.toEqual({ id: "lp-asset-1" });
    expect(mocks.livepeerGetById).toHaveBeenCalledTimes(2);

    await expect(
      deleteAsset("084004dd-e1dd-459a-a4a3-a72ad073f8cd", AUTH),
    ).resolves.toEqual({
      assetId: "084004dd-e1dd-459a-a4a3-a72ad073f8cd",
      deleted: true,
    });
    expect(mocks.livepeerDelete).toHaveBeenCalledWith(
      "084004dd-e1dd-459a-a4a3-a72ad073f8cd",
    );
    expect(mocks.fwDelete).not.toHaveBeenCalled();
    expect(mocks.bunnyDelete).not.toHaveBeenCalled();
  });

  it("routes fetchAssetId and getLivepeerAsset to Bunny with bunny_video_id when provider='bunny'", async () => {
    mocks.videoMaybeSingle.mockResolvedValue({
      data: {
        provider: "bunny",
        bunny_video_id: "bunny-guid-42",
      },
      error: null,
    });

    await fetchAssetId("legacy-asset-id");
    expect(mocks.bunnyGetById).toHaveBeenCalledWith("bunny-guid-42");

    await getLivepeerAsset("legacy-asset-id");
    expect(mocks.bunnyGetById).toHaveBeenCalledTimes(2);
    expect(mocks.bunnyGetById).toHaveBeenLastCalledWith("bunny-guid-42");
  });

  it("binds Bunny upload session to authenticated wallet in getLivepeerUploadUrl", async () => {
    mocks.bunnyCreate.mockResolvedValueOnce({
      data: {
        asset: { id: "new-bunny-guid", playbackId: "new-bunny-guid" },
        tusEndpoint: "https://video.bunnycdn.com/tusupload",
      },
    });

    const session = await getLivepeerUploadUrl(AUTH, "My Video", OTHER, 1024);
    expect(session?.asset?.id).toBe("new-bunny-guid");
    expect(mocks.bunnySessionInsert).toHaveBeenCalledWith({
      bunny_video_id: "new-bunny-guid",
      creator_id: CREATOR,
    });
  });

  it("enforces creator ownership and active provider on deleteAsset", async () => {
    // Non-owner rejected
    mocks.videoMaybeSingle.mockResolvedValueOnce({
      data: {
        id: 10,
        asset_id: "asset-10",
        creator_id: OTHER,
        provider: "frameworks",
        bunny_video_id: "retained-bunny",
      },
      error: null,
    });
    await expect(deleteAsset("asset-10", AUTH)).rejects.toThrow(
      "Asset ownership authorization failed",
    );
    expect(mocks.providerDelete).not.toHaveBeenCalled();
    expect(mocks.bunnyDelete).not.toHaveBeenCalled();

    // Owner on rolled-back row deletes from FrameWorks, NOT Bunny
    mocks.videoMaybeSingle.mockResolvedValue({
      data: {
        id: 10,
        asset_id: "asset-10",
        creator_id: CREATOR,
        provider: "frameworks",
        bunny_video_id: "retained-bunny",
      },
      error: null,
    });
    await expect(deleteAsset("asset-10", AUTH)).resolves.toEqual({
      assetId: "asset-10",
      deleted: true,
    });
    expect(mocks.fwDelete).toHaveBeenCalledWith("asset-10");
    expect(mocks.livepeerDelete).not.toHaveBeenCalled();
    expect(mocks.bunnyDelete).not.toHaveBeenCalled();
  });
});
