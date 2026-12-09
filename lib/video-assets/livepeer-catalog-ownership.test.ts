import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAsset: vi.fn(),
  getStreamOrNull: vi.fn(),
  getStreamByPlaybackId: vi.fn(),
  getStreamByStreamId: vi.fn(),
  getSession: vi.fn(),
  providerId: vi.fn(() => "livepeer"),
}));

vi.mock("@/lib/video-provider/config", () => ({
  resolveVideoProviderId: () => mocks.providerId(),
}));

vi.mock("@/lib/livepeer/studio-api", () => ({
  getLivepeerAsset: mocks.getAsset,
  getLivepeerStreamOrNull: mocks.getStreamOrNull,
}));

vi.mock("@/lib/livepeer/studio-session", () => ({
  getLivepeerSessionOrNull: mocks.getSession,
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
const sessionId = "session-abc";

const parentStreamRow = {
  stream_id: streamUuid,
  playback_id: parentPlay,
  allow_clipping: true,
  story_ip_id: "verified-parent-ip",
  creator_id: owner,
};

describe("verifyLivepeerClipForCatalog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getStreamByPlaybackId.mockResolvedValue(parentStreamRow);
    mocks.getSession.mockResolvedValue({ id: sessionId, parentId: streamUuid });
  });

  const specClipAsset = {
    id: "clip-1",
    playbackId: "real-play",
    source: { type: "clip" as const, sessionId, playbackId: parentPlay },
  };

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
    mocks.getAsset.mockResolvedValue(specClipAsset);
    await expect(
      verifyLivepeerClipForCatalog({
        assetId: "clip-1",
        playbackIdFromClient: "forged-play",
        parentPlaybackId: parentPlay,
        clipperAddress: owner,
      }),
    ).rejects.toBeInstanceOf(LivepeerCatalogForbiddenError);
  });

  it("rejects own upload asset with another creator's parent (no clip provenance)", async () => {
    mocks.getStreamByPlaybackId.mockResolvedValue({
      ...parentStreamRow,
      creator_id: stranger,
    });
    mocks.getAsset.mockResolvedValue({
      id: "upload-1",
      playbackId: "real-play",
      source: { type: "directUpload" },
      creatorId: { type: "unverified", value: owner },
    });
    await expect(
      verifyLivepeerClipForCatalog({
        assetId: "upload-1",
        playbackIdFromClient: "real-play",
        parentPlaybackId: parentPlay,
        clipperAddress: owner,
      }),
    ).rejects.toBeInstanceOf(LivepeerCatalogForbiddenError);
  });

  it("rejects clip missing source linkage when parent is required", async () => {
    mocks.getAsset.mockResolvedValue({
      id: "clip-1",
      playbackId: "real-play",
      source: { type: "clip" },
    });
    await expect(
      verifyLivepeerClipForCatalog({
        assetId: "clip-1",
        playbackIdFromClient: "real-play",
        parentPlaybackId: parentPlay,
        clipperAddress: owner,
      }),
    ).rejects.toBeInstanceOf(LivepeerCatalogForbiddenError);
  });

  it("rejects stranger when Livepeer creatorId does not match", async () => {
    mocks.getAsset.mockResolvedValue({
      ...specClipAsset,
      creatorId: { type: "unverified", value: owner },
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

  it("allows owner and returns server-derived parent Story id", async () => {
    mocks.getAsset.mockResolvedValue({
      ...specClipAsset,
      creatorId: { type: "unverified", value: owner },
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
      parentStoryIpId: "verified-parent-ip",
    });
  });

  it("allows viewer clips without creatorId when session ties to parent stream", async () => {
    mocks.getAsset.mockResolvedValue({
      id: "clip-1",
      playbackId: "real-play",
      source: { type: "clip", sessionId },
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

  it("accepts sourceId-only clip provenance (stream sourceId)", async () => {
    mocks.getAsset.mockResolvedValue({
      id: "clip-1",
      playbackId: "real-play",
      source: { type: "clip", sourceId: streamUuid },
    });
    await expect(
      verifyLivepeerClipForCatalog({
        assetId: "clip-1",
        playbackIdFromClient: "real-play",
        parentPlaybackId: parentPlay,
        clipperAddress: owner,
      }),
    ).resolves.toMatchObject({ parentPlaybackId: parentPlay });
  });
});

describe("verifyLivepeerRecordingForCatalog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.providerId.mockReturnValue("livepeer");
    mocks.getStreamByStreamId.mockResolvedValue({
      creator_id: owner,
      playback_id: parentPlay,
    });
    mocks.getStreamOrNull.mockResolvedValue({
      id: streamUuid,
      creatorId: { type: "unverified", value: owner },
    });
    mocks.getSession.mockResolvedValue({ id: sessionId, parentId: streamUuid });
  });

  it("accepts OpenAPI-shaped recording sources via session on parent stream", async () => {
    await expect(
      verifyLivepeerRecordingForCatalog(
        {
          id: "rec-1",
          playbackId: "rec-play",
          source: { type: "recording", sessionId },
        },
        owner,
        streamUuid,
      ),
    ).resolves.toMatchObject({ playbackId: "rec-play" });
  });

  it("rejects recordings whose stream owner mismatches", async () => {
    await expect(
      verifyLivepeerRecordingForCatalog(
        {
          id: "rec-1",
          playbackId: "rec-play",
          source: { type: "recording", sessionId },
        },
        stranger,
        streamUuid,
      ),
    ).rejects.toBeInstanceOf(LivepeerCatalogForbiddenError);
  });

  it("accepts server-fetched FrameWorks recordings with streamId provenance", async () => {
    mocks.providerId.mockReturnValue("livepeer");
    await expect(
      verifyLivepeerRecordingForCatalog(
        {
          id: "rec-fw",
          playbackId: "rec-play",
          source: { type: "recording", streamId: streamUuid },
        },
        owner,
        streamUuid,
        "frameworks-provider",
      ),
    ).resolves.toMatchObject({ playbackId: "rec-play" });
    expect(mocks.getSession).not.toHaveBeenCalled();
  });

  it("rejects streamId-only recordings for livepeer-studio provenance", async () => {
    await expect(
      verifyLivepeerRecordingForCatalog(
        {
          id: "rec-fw",
          playbackId: "rec-play",
          source: { type: "recording", streamId: streamUuid },
        },
        owner,
        streamUuid,
        "livepeer-studio",
      ),
    ).rejects.toBeInstanceOf(LivepeerCatalogForbiddenError);
  });

  it("proves clip session via GET session parentId without record filter", async () => {
    mocks.getSession.mockResolvedValue({ id: sessionId, parentId: streamUuid });
    mocks.getAsset.mockResolvedValue({
      id: "clip-1",
      playbackId: "real-play",
      source: { type: "clip", sessionId },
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