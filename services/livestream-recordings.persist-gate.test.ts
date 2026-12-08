import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  syncGate: vi.fn(),
  resolveParent: vi.fn(),
  verify: vi.fn(),
  create: vi.fn(),
  thumb: vi.fn(),
  providerId: vi.fn(() => "frameworks" as const),
}));

vi.mock("@/lib/video-provider/config", () => ({
  resolveVideoProviderId: () => mocks.providerId(),
  frameworksReplayEnabled: () => true,
}));

vi.mock("@/lib/livepeer/recording-parent-stream", () => ({
  resolveParentStreamIdForRecording: mocks.resolveParent,
}));

vi.mock("@/lib/video-assets/livepeer-catalog-ownership", () => ({
  verifyLivepeerRecordingForCatalog: mocks.verify,
}));

vi.mock("@/lib/video-assets/server-catalog", () => ({
  createLivestreamVideoAsset: mocks.create,
}));

vi.mock("@/services/livepeer-clips", () => ({
  getClipThumbnailUrl: mocks.thumb,
}));

vi.mock("@/services/streams", () => ({
  getStreamByStreamId: vi.fn().mockResolvedValue({
    creator_id: "0x" + "b".repeat(40),
    playback_id: "parent-play",
    save_recording: true,
    requires_metoken: true,
    metoken_price: 3,
    thumbnail_url: null,
    name: "Gated live",
  }),
}));

vi.mock("@/lib/video-provider/frameworks/recording-catalog-gate", () => ({
  syncFrameworksRecordingCatalogGate: mocks.syncGate,
}));

import { persistRecordingAsset } from "./livestream-recordings";

describe("persistRecordingAsset FrameWorks gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.syncGate.mockResolvedValue(undefined);
    mocks.resolveParent.mockResolvedValue({ streamId: "stream-1", source: "frameworks_stream_id" });
    mocks.thumb.mockResolvedValue(null);
    mocks.verify.mockImplementation(async (asset) => asset);
    mocks.create.mockResolvedValue({ id: 1 });
  });

  it("syncs recording gate after catalog insert on stream.idle path", async () => {
    const asset = {
      id: "hash",
      playbackId: "play",
      status: { phase: "ready" },
      source: { type: "recording", streamId: "stream-1" },
    };

    const result = await persistRecordingAsset(asset, {
      provenance: "frameworks-provider",
    });

    expect(result.outcome).toBe("persisted");
    expect(mocks.syncGate).toHaveBeenCalledWith(
      expect.objectContaining({
        assetId: "hash",
        playbackId: "play",
        parentStream: expect.objectContaining({
          requires_metoken: true,
          metoken_price: 3,
        }),
      }),
    );
  });
});