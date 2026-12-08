import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAsset: vi.fn(),
  getStreamOrNull: vi.fn(),
  getStreamByPlaybackId: vi.fn(),
  getStreamByStreamId: vi.fn(),
}));

vi.mock("@/lib/livepeer/studio-api", () => ({
  getLivepeerAsset: mocks.getAsset,
  getLivepeerStreamOrNull: mocks.getStreamOrNull,
}));

vi.mock("@/services/streams", () => ({
  getStreamByPlaybackId: mocks.getStreamByPlaybackId,
  getStreamByStreamId: mocks.getStreamByStreamId,
}));

import {
  LivepeerCatalogAssetNotFoundError,
  LivepeerCatalogForbiddenError,
} from "@/lib/video-assets/catalog-errors";
import {
  verifyLivepeerClipForCatalog,
  verifyLivepeerRecordingForCatalog,
} from "@/lib/video-assets/livepeer-catalog-ownership";

const owner = `0x${"a".repeat(40)}`;
const stranger = `0x${"b".repeat(40)}`;
const parentPlay = "parent-play";
const streamUuid = "stream-live-id";

describe("verifyLivepeerClipForCatalog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getStreamByPlaybackId.mockResolvedValue({
      stream_id: streamUuid,
      playback_id: parentPlay,
      allow_clipping: true,
    });
  });

  it("returns 404 path when Livepeer does not know the asset", async () => {
    mocks.getAsset.mockResolvedValue(null);
    await expect(
      verifyLivepeerClipForCatalog({
        assetId: "missing-asset",
        playbackIdFromClient: "any-play",
        parentPlaybackId: parentPlay,
        clipperAddress: owner,
      }),
    ).rejects.toBeInstanceOf(LivepeerCatalogAssetNotFoundError);
  });

  it("rejects playback id tampering (403)", async () => {
    mocks.getAsset.mockResolvedValue({
      id: "clip-1",
      playbackId: "real-play",
      source: { type: "clip", streamId: streamUuid },
    });
    await expect(
      verifyLivepeerClipForCatalog({
        assetId: "clip-1",
        playbackIdFromClient: "forged-play",
        parentPlaybackId: parentPlay,
        clipperAddress: owner,
      }),
    ).rejects.toBeInstanceOf(LivepeerCatalogForbiddenError);
  });

  it("rejects stranger claiming victim playback (403, no write)", async () => {
    mocks.getAsset.mockResolvedValue({
      id: "clip-1",
      playbackId: "real-play",
      creatorId: { type: "unverified", value: owner },
      source: { type: "clip", streamId: streamUuid },
    });
    await expect(
      verifyLivepeerClipForCatalog({
        assetId: "clip-1",
        playbackIdFromClient: "real-play",
        parentPlaybackId: parentPlay,
        clipperAddress: stranger,
      }),
    ).rejects.toBeInstanceOf(LivepeerCatalogForbiddenError);
  });

  it("allows owner when Livepeer identity matches", async () => {
    mocks.getAsset.mockResolvedValue({
      id: "clip-1",
      playbackId: "real-play",
      creatorId: { type: "unverified", value: owner },
      source: { type: "clip", streamId: streamUuid },
    });
    await expect(
      verifyLivepeerClipForCatalog({
        assetId: "clip-1",
        playbackIdFromClient: "real-play",
        parentPlaybackId: parentPlay,
        clipperAddress: owner,
      }),
    ).resolves.toMatchObject({
      asset: { playbackId: "real-play" },
      parentPlaybackId: parentPlay,
    });
  });

  it("allows viewer clips without creatorId when source stream matches parent", async () => {
    mocks.getAsset.mockResolvedValue({
      id: "clip-1",
      playbackId: "real-play",
      source: { type: "clip", streamId: streamUuid },
    });
    await expect(
      verifyLivepeerClipForCatalog({
        assetId: "clip-1",
        playbackIdFromClient: "real-play",
        parentPlaybackId: parentPlay,
        clipperAddress: owner,
      }),
    ).resolves.toBeDefined();
  });
});

describe("verifyLivepeerRecordingForCatalog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getStreamByStreamId.mockResolvedValue({
      creator_id: owner,
      playback_id: parentPlay,
    });
    mocks.getStreamOrNull.mockResolvedValue({
      id: streamUuid,
      creatorId: { type: "unverified", value: owner },
    });
  });

  it("rejects recordings whose stream owner mismatches", async () => {
    mocks.getStreamByStreamId.mockResolvedValue({
      creator_id: owner,
      playback_id: parentPlay,
    });
    await expect(
      verifyLivepeerRecordingForCatalog(
        {
          id: "rec-1",
          playbackId: "rec-play",
          source: { type: "recording", streamId: streamUuid },
        },
        stranger,
      ),
    ).rejects.toBeInstanceOf(LivepeerCatalogForbiddenError);
  });
});