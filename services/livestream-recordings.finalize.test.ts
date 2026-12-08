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
}));

vi.mock("@/lib/video-provider/config", () => ({
  resolveVideoProviderId: () => "livepeer",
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