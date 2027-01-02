import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VideoAsset } from "@/lib/types/video-asset";

const mocks = vi.hoisted(() => ({
  verifyWalletAuthArgs: vi.fn(),
  bunnyGet: vi.fn(),
  sessionMaybeSingle: vi.fn(),
  videoMaybeSingle: vi.fn(),
  insertSingle: vi.fn(),
  updateSingle: vi.fn(),
  updateSpy: vi.fn(),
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
  },
}));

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
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  }),
}));

import {
  createVideoAsset,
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
    mocks.verifyWalletAuthArgs.mockResolvedValue({ address: CREATOR });
    mocks.bunnyGet.mockResolvedValue({ id: "bunny-guid-100" });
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
});
