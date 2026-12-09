import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getStream: vi.fn(),
  getSessions: vi.fn(),
  getAsset: vi.fn(),
  listRecent: vi.fn(),
  resolveParent: vi.fn(),
  verify: vi.fn(),
  create: vi.fn(),
  thumb: vi.fn(),
  providerId: vi.fn(() => "livepeer" as "livepeer" | "frameworks"),
}));

vi.mock("@/lib/video-provider/config", () => ({
  resolveVideoProviderId: () => mocks.providerId(),
  frameworksReplayEnabled: () => true,
}));

vi.mock("@/services/streams", () => ({
  getStreamByStreamId: mocks.getStream,
}));

vi.mock("@/lib/livepeer/studio-api", () => ({
  getStreamSessions: mocks.getSessions,
  getLivepeerAsset: mocks.getAsset,
  listRecentRecordingAssets: mocks.listRecent,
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

vi.mock("@/lib/video-provider/frameworks/recording-catalog-gate", () => ({
  syncFrameworksRecordingCatalogGate: vi.fn().mockResolvedValue(undefined),
}));

import { finalizeStreamRecordings } from "./livestream-recordings";

const streamId = "stream-parent";
const recording = (sessionId: string) => ({
  id: `rec-${sessionId}`,
  playbackId: `play-${sessionId}`,
  status: { phase: "ready" },
  source: { type: "recording", sessionId },
});

describe("finalizeStreamRecordings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.providerId.mockReturnValue("livepeer");
    mocks.getStream.mockResolvedValue({
      creator_id: "0x" + "a".repeat(40),
      playback_id: "parent-play",
      save_recording: true,
      thumbnail_url: null,
      name: "Live",
    });
    mocks.getSessions.mockResolvedValue([
      { id: "sess-1", recordingStatus: "ready" },
      { id: "sess-2", recordingStatus: "ready" },
    ]);
    mocks.listRecent.mockResolvedValue([]);
    mocks.resolveParent.mockImplementation(async (_asset) => ({
      streamId,
      source: "recording_session",
    }));
    mocks.thumb.mockResolvedValue(null);
    mocks.verify.mockResolvedValue(recording("sess-1"));
    mocks.create.mockResolvedValue({ id: 1 });
  });

  it("catalogs FrameWorks session artifactHash via assets.get (not node id)", async () => {
    mocks.providerId.mockReturnValue("frameworks");
    const artifactHash = "0xframeworksrecordinghash";
    mocks.getSessions.mockResolvedValue([
      { id: artifactHash, recordingStatus: "ready" },
    ]);
    mocks.getAsset.mockResolvedValue({
      id: artifactHash,
      playbackId: "play-fw",
      status: { phase: "ready" },
      source: { type: "recording", streamId },
    });
    mocks.resolveParent.mockResolvedValue({
      streamId,
      source: "frameworks_stream_id",
    });
    mocks.verify.mockImplementation(async (_asset, _creator, _stream, provenance) => {
      expect(provenance).toBe("frameworks-provider");
      return {
        id: artifactHash,
        playbackId: "play-fw",
        source: { type: "recording", streamId },
      };
    });

    const result = await finalizeStreamRecordings(streamId);
    expect(result.created).toBe(1);
    expect(mocks.getAsset).toHaveBeenCalledWith(artifactHash);
    expect(mocks.verify).toHaveBeenCalledWith(
      expect.objectContaining({
        id: artifactHash,
        source: { type: "recording", streamId },
      }),
      expect.any(String),
      streamId,
      "frameworks-provider",
    );
    expect(mocks.create).toHaveBeenCalled();
  });

  it("fails finalize when a recording exists but is still processing", async () => {
    mocks.getAsset.mockResolvedValue({
      id: "0xhash",
      playbackId: "play-fw",
      status: { phase: "processing" },
      source: { type: "recording", streamId },
    });

    await expect(finalizeStreamRecordings(streamId)).rejects.toThrow(
      /Finalize stream recordings failed/,
    );
  });

  it("does not fail finalize when a ready session is permanently unmatchable", async () => {
    mocks.providerId.mockReturnValue("frameworks");
    mocks.getSessions.mockResolvedValue([
      { id: "0xmissing", recordingStatus: "ready" },
    ]);
    mocks.getAsset.mockResolvedValue(null);
    mocks.listRecent.mockResolvedValue([]);

    const result = await finalizeStreamRecordings(streamId);
    expect(result).toEqual({ created: 0, skipped: 1 });
  });

  it("fails finalize when upstream asset lookup is transient", async () => {
    mocks.getAsset.mockRejectedValueOnce(
      new Error("Failed to fetch Livepeer asset (transient): 503"),
    );

    await expect(finalizeStreamRecordings(streamId)).rejects.toThrow(
      /Finalize stream recordings failed/,
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("processes later sessions after a transient failure on an earlier one", async () => {
    mocks.getAsset.mockImplementation(async (id: string) => {
      if (id === "sess-1") return recording("sess-1");
      if (id === "sess-2") return recording("sess-2");
      return null;
    });

    let createCalls = 0;
    mocks.create.mockImplementation(async () => {
      createCalls += 1;
      if (createCalls === 1) {
        throw new Error("database unavailable");
      }
      return { id: 2 };
    });

    mocks.verify.mockImplementation(async (asset) => asset);

    await expect(finalizeStreamRecordings(streamId)).rejects.toThrow(
      /Finalize stream recordings failed/,
    );
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });
});