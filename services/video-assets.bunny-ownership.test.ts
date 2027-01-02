import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VideoAsset } from "@/lib/types/video-asset";

const mocks = vi.hoisted(() => ({
  verifyWalletAuthArgs: vi.fn(),
  bunnyGet: vi.fn(),
  bunnyDelete: vi.fn(),
  fwDelete: vi.fn(),
  livepeerDelete: vi.fn(),
  providerDelete: vi.fn(),
  sessionMaybeSingle: vi.fn(),
  videoMaybeSingle: vi.fn(),
  insertSingle: vi.fn(),
  updateSingle: vi.fn(),
  updateSpy: vi.fn(),
  deleteEq: vi.fn(),
}));

vi.mock("@/lib/auth/require-wallet", () => ({
  verifyWalletAuthArgs: (...args: unknown[]) => mocks.verifyWalletAuthArgs(...args),
}));

vi.mock("@/lib/sdk/supabase/server", () => ({
  createClient: vi.fn(),
}));

vi.mock("@/lib/video-provider/bunny/assets", () => ({
  bunnyAssets: {
    get: (...args: unknown[]) => mocks.bunnyGet(...args),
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
      delete: (...args: unknown[]) =>
        id === "frameworks" ? mocks.fwDelete(...args) : mocks.livepeerDelete(...args),
    }),
    requireVideoProviderForUploadsAndAssets: () => ({
      assets: {
        delete: (...args: unknown[]) => mocks.providerDelete(...args),
      },
    }),
    requireVodAssetsAdapter: () => ({
      delete: (...args: unknown[]) => mocks.providerDelete(...args),
    }),
  };
});

vi.mock("@/lib/sdk/supabase/service", () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      if (table === "bunny_upload_sessions") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: mocks.sessionMaybeSingle,
            }),
          }),
        };
      }
      if (table === "video_assets") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: mocks.videoMaybeSingle,
            }),
            or: () => ({
              maybeSingle: mocks.videoMaybeSingle,
            }),
          }),
          insert: () => ({
            select: () => ({
              single: mocks.insertSingle,
            }),
          }),
          update: (payload: unknown) => {
            mocks.updateSpy(payload);
            return {
              eq: () => ({
                select: () => ({
                  single: mocks.updateSingle,
                }),
              }),
            };
          },
          delete: () => ({
            eq: mocks.deleteEq,
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  }),
}));

import {
  createVideoAsset,
  deleteVideoAsset,
  updateVideoAsset,
  updateVideoAssetMintingStatus,
  updateVideoAssetStoryIPStatus,
} from "./video-assets";

const CREATOR = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const AUTH = { address: CREATOR, signature: "0xsig", timestamp: 12345 };

const draftInput = {
  title: "Test Upload",
  asset_id: "bunny-guid-100",
  playback_id: "bunny-guid-100",
  creator_id: CREATOR,
  status: "draft",
  category: "",
  location: "",
  description: "",
  thumbnailUri: "",
  duration: null,
  views_count: 0,
  likes_count: 0,
  is_minted: false,
  token_id: null,
  contract_address: null,
  minted_at: null,
  mint_transaction_hash: null,
  royalty_percentage: null,
  price: null,
  max_supply: null,
  current_supply: 0,
  metadata_uri: null,
  attributes: null,
  requires_metoken: false,
  metoken_price: null,
  creator_metoken_id: null,
  subtitles_uri: null,
  subtitles: null,
  story_ip_registered: false,
  story_ip_id: null,
  story_ip_registration_tx: null,
  story_ip_registered_at: null,
  story_license_terms_id: null,
  story_license_template_id: null,
  splits_address: null,
  livepeer_attestation_id: null,
} as Omit<VideoAsset, "id" | "created_at" | "updated_at">;

describe("Bunny & video-assets ownership enforcement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("VOD_PROVIDER", "bunny");
    vi.stubEnv("VIDEO_PROVIDER", "livepeer");
    vi.stubEnv("BUNNY_STREAM_LIBRARY_ID", "777");
    vi.stubEnv("BUNNY_STREAM_API_KEY", "secret");
    vi.stubEnv("BUNNY_STREAM_CDN_HOSTNAME", "vz-demo.b-cdn.net");
    mocks.verifyWalletAuthArgs.mockResolvedValue({ address: CREATOR });
    mocks.bunnyGet.mockResolvedValue({ id: "bunny-guid-100" });
    mocks.bunnyDelete.mockResolvedValue(undefined);
    mocks.fwDelete.mockResolvedValue(undefined);
    mocks.livepeerDelete.mockResolvedValue(undefined);
    mocks.providerDelete.mockResolvedValue(undefined);
    mocks.deleteEq.mockResolvedValue({ error: null });
    mocks.videoMaybeSingle.mockResolvedValue({ data: null, error: null });
    mocks.insertSingle.mockResolvedValue({
      data: { id: 99, asset_id: "bunny-guid-100", provider: "bunny" },
      error: null,
    });
    mocks.updateSingle.mockResolvedValue({
      data: { id: 99, status: "published" },
      error: null,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects createVideoAsset when Bunny video has no bound upload session", async () => {
    mocks.sessionMaybeSingle.mockResolvedValueOnce({ data: null, error: null });
    await expect(createVideoAsset(draftInput, undefined, AUTH)).rejects.toThrow(
      "Upload draft ownership authorization failed",
    );
    expect(mocks.bunnyGet).not.toHaveBeenCalled();
  });

  it("rejects createVideoAsset when Bunny upload session belongs to another wallet", async () => {
    mocks.sessionMaybeSingle.mockResolvedValueOnce({
      data: { creator_id: OTHER },
      error: null,
    });
    await expect(createVideoAsset(draftInput, undefined, AUTH)).rejects.toThrow(
      "Upload draft ownership authorization failed",
    );
    expect(mocks.bunnyGet).not.toHaveBeenCalled();
  });

  it("allows createVideoAsset when Bunny upload session matches authenticated wallet", async () => {
    mocks.sessionMaybeSingle.mockResolvedValueOnce({
      data: { creator_id: CREATOR },
      error: null,
    });
    const created = await createVideoAsset(draftInput, undefined, AUTH);
    expect(created).toMatchObject({ id: 99, provider: "bunny" });
    expect(mocks.bunnyGet).toHaveBeenCalledWith("bunny-guid-100");
  });

  it("rejects updateVideoAsset publish/mint/gating changes without wallet auth or from non-owner", async () => {
    mocks.videoMaybeSingle.mockResolvedValue({
      data: { id: 99, creator_id: CREATOR, provider: "bunny", status: "draft", bunny_video_id: "bunny-guid-100" },
      error: null,
    });

    await expect(updateVideoAsset(99, { status: "published" })).rejects.toThrow(
      "Wallet authorization is required",
    );
    await expect(updateVideoAsset(99, { token_id: "1", contract_address: "0xabc" })).rejects.toThrow(
      "Wallet authorization is required",
    );
    await expect(updateVideoAsset(99, { requires_metoken: true })).rejects.toThrow(
      "Wallet authorization is required",
    );

    mocks.verifyWalletAuthArgs.mockResolvedValueOnce({ address: OTHER });
    await expect(updateVideoAsset(99, { status: "published" }, AUTH)).rejects.toThrow(
      "Video ownership authorization failed",
    );
    expect(mocks.updateSpy).not.toHaveBeenCalled();

    // Also enforces on non-Bunny rows in livepeer mode.
    mocks.videoMaybeSingle.mockResolvedValue({
      data: { id: 100, creator_id: CREATOR, provider: "livepeer", status: "draft", bunny_video_id: null },
      error: null,
    });
    await expect(updateVideoAsset(100, { status: "published" })).rejects.toThrow(
      "Wallet authorization is required",
    );
  });

  it("rejects minting and Story IP status updates without verified creator wallet", async () => {
    mocks.videoMaybeSingle.mockResolvedValue({
      data: { id: 99, creator_id: CREATOR },
      error: null,
    });

    await expect(
      updateVideoAssetMintingStatus(99, {
        token_id: "1",
        contract_address: "0xnft",
        mint_transaction_hash: "0xtx",
      }),
    ).rejects.toThrow("Wallet authorization is required");

    mocks.verifyWalletAuthArgs.mockResolvedValueOnce({ address: OTHER });
    await expect(
      updateVideoAssetMintingStatus(
        99,
        { token_id: "1", contract_address: "0xnft", mint_transaction_hash: "0xtx" },
        AUTH,
      ),
    ).rejects.toThrow("Video ownership authorization failed");

    await expect(
      updateVideoAssetStoryIPStatus(99, {
        story_ip_registered: true,
        story_ip_id: "0xip",
        story_ip_registration_tx: "0xtx",
      }),
    ).rejects.toThrow("Wallet authorization is required");

    mocks.verifyWalletAuthArgs.mockResolvedValueOnce({ address: OTHER });
    await expect(
      updateVideoAssetStoryIPStatus(
        99,
        {
          story_ip_registered: true,
          story_ip_id: "0xip",
          story_ip_registration_tx: "0xtx",
        },
        AUTH,
      ),
    ).rejects.toThrow("Video ownership authorization failed");

    expect(mocks.updateSpy).not.toHaveBeenCalled();
  });

  it("rejects unauthorized deleteVideoAsset without calling provider or DB delete", async () => {
    mocks.videoMaybeSingle.mockResolvedValue({
      data: {
        id: 77,
        asset_id: "legacy-fw-asset",
        creator_id: CREATOR,
        provider: "bunny",
        bunny_video_id: "bunny-guid-migrated",
      },
      error: null,
    });

    await expect(
      deleteVideoAsset("legacy-fw-asset", undefined as never),
    ).rejects.toThrow("Wallet authorization is required");
    expect(mocks.bunnyDelete).not.toHaveBeenCalled();
    expect(mocks.providerDelete).not.toHaveBeenCalled();
    expect(mocks.deleteEq).not.toHaveBeenCalled();

    mocks.verifyWalletAuthArgs.mockResolvedValueOnce({ address: OTHER });
    await expect(deleteVideoAsset("legacy-fw-asset", AUTH)).rejects.toThrow(
      "Asset ownership authorization failed",
    );
    expect(mocks.bunnyDelete).not.toHaveBeenCalled();
    expect(mocks.providerDelete).not.toHaveBeenCalled();
    expect(mocks.deleteEq).not.toHaveBeenCalled();
  });

  it("deletes migrated Bunny videos from Bunny (not global provider) and removes DB row by id", async () => {
    vi.stubEnv("VOD_PROVIDER", "frameworks");
    vi.stubEnv("VIDEO_PROVIDER", "frameworks");
    mocks.videoMaybeSingle.mockResolvedValueOnce({
      data: {
        id: 77,
        asset_id: "legacy-fw-asset",
        creator_id: CREATOR,
        provider: "bunny",
        bunny_video_id: "bunny-guid-migrated",
      },
      error: null,
    });

    await expect(deleteVideoAsset("legacy-fw-asset", AUTH)).resolves.toEqual({
      success: true,
    });
    expect(mocks.bunnyDelete).toHaveBeenCalledWith("bunny-guid-migrated");
    expect(mocks.providerDelete).not.toHaveBeenCalled();
    expect(mocks.deleteEq).toHaveBeenCalledWith("id", 77);
  });

  it("deletes rolled-back videos from active provider even when bunny_video_id is retained", async () => {
    vi.stubEnv("VOD_PROVIDER", "bunny");
    vi.stubEnv("VIDEO_PROVIDER", "frameworks");
    mocks.videoMaybeSingle.mockResolvedValueOnce({
      data: {
        id: 88,
        asset_id: "fw-asset-1",
        creator_id: CREATOR,
        provider: "frameworks",
        bunny_video_id: "retained-bunny-guid",
      },
      error: null,
    });

    await expect(deleteVideoAsset("fw-asset-1", AUTH)).resolves.toEqual({
      success: true,
    });
    expect(mocks.fwDelete).toHaveBeenCalledWith("fw-asset-1");
    expect(mocks.livepeerDelete).not.toHaveBeenCalled();
    expect(mocks.bunnyDelete).not.toHaveBeenCalled();
    expect(mocks.deleteEq).toHaveBeenCalledWith("id", 88);
  });

  it("preserves the catalog record when Bunny delete fails with a temporary error", async () => {
    mocks.videoMaybeSingle.mockResolvedValueOnce({
      data: {
        id: 79,
        asset_id: "legacy-fw-asset",
        creator_id: CREATOR,
        provider: "bunny",
        bunny_video_id: "bunny-guid-temp-fail",
      },
      error: null,
    });
    mocks.bunnyDelete.mockRejectedValueOnce(
      new Error("Bunny Stream delete video failed (HTTP 503)"),
    );

    await expect(deleteVideoAsset("legacy-fw-asset", AUTH)).rejects.toThrow(
      "Bunny Stream delete video failed (HTTP 503)",
    );
    expect(mocks.bunnyDelete).toHaveBeenCalledWith("bunny-guid-temp-fail");
    expect(mocks.deleteEq).not.toHaveBeenCalled();
  });

  it("routes legacy provider='livepeer' rows to actual Livepeer even when global VIDEO_PROVIDER=frameworks and VOD_PROVIDER=bunny", async () => {
    vi.stubEnv("VIDEO_PROVIDER", "frameworks");
    vi.stubEnv("VOD_PROVIDER", "bunny");
    mocks.videoMaybeSingle.mockResolvedValueOnce({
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
      deleteVideoAsset("084004dd-e1dd-459a-a4a3-a72ad073f8cd", AUTH),
    ).resolves.toEqual({ success: true });
    expect(mocks.livepeerDelete).toHaveBeenCalledWith(
      "084004dd-e1dd-459a-a4a3-a72ad073f8cd",
    );
    expect(mocks.fwDelete).not.toHaveBeenCalled();
    expect(mocks.bunnyDelete).not.toHaveBeenCalled();
    expect(mocks.deleteEq).toHaveBeenCalledWith("id", 180);
  });

  it("routes existing provider=null catalog rows to active VIDEO_PROVIDER (not Bunny VOD_PROVIDER)", async () => {
    vi.stubEnv("VIDEO_PROVIDER", "frameworks");
    vi.stubEnv("VOD_PROVIDER", "bunny");
    mocks.videoMaybeSingle.mockResolvedValueOnce({
      data: {
        id: 187,
        asset_id: "2026121501132707749485b2316c1c",
        creator_id: CREATOR,
        provider: null,
        bunny_video_id: null,
      },
      error: null,
    });

    await expect(
      deleteVideoAsset("2026121501132707749485b2316c1c", AUTH),
    ).resolves.toEqual({ success: true });
    expect(mocks.providerDelete).toHaveBeenCalledWith(
      "2026121501132707749485b2316c1c",
    );
    expect(mocks.bunnyDelete).not.toHaveBeenCalled();
    expect(mocks.deleteEq).toHaveBeenCalledWith("id", 187);
  });
});
