import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  resolveParent: vi.fn(),
  getStream: vi.fn(),
  verify: vi.fn(),
  create: vi.fn(),
  thumb: vi.fn(),
}));

vi.mock("@/lib/video-provider/config", () => ({
  resolveVideoProviderId: () => "livepeer",
  frameworksReplayEnabled: () => true,
}));

vi.mock("@/lib/livepeer/recording-parent-stream", () => ({
  resolveParentStreamIdForRecording: mocks.resolveParent,
}));

vi.mock("@/services/streams", () => ({
  getStreamByStreamId: mocks.getStream,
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

import { persistRecordingAsset } from "./livestream-recordings";

const recording = {
  id: "rec-1",
  playbackId: "rec-play",
  status: { phase: "ready" },
  source: { type: "recording", sessionId: "sess-1" },
};

describe("persistRecordingAsset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveParent.mockResolvedValue({
      streamId: "stream-1",
      source: "recording_session",
    });
    mocks.getStream.mockResolvedValue({
      creator_id: "0x" + "a".repeat(40),
      playback_id: "stream-play",
      save_recording: true,
      thumbnail_url: null,
      name: "Live",
    });
    mocks.verify.mockResolvedValue(recording);
    mocks.thumb.mockResolvedValue(null);
    mocks.create.mockResolvedValue({ id: 1 });
  });

  it("resolves parent stream without webhook hint and returns persisted", async () => {
    const result = await persistRecordingAsset(recording);
    expect(result).toEqual({ outcome: "persisted", row: { id: 1 } });
    expect(mocks.resolveParent).toHaveBeenCalledWith(recording, undefined);
  });

  it("returns explicit skipped outcome when parent stream cannot be resolved", async () => {
    mocks.resolveParent.mockResolvedValue({
      streamId: null,
      reason: "livepeer_session_not_found",
    });
    const result = await persistRecordingAsset(recording);
    expect(result).toMatchObject({
      outcome: "skipped",
      reason: "livepeer_session_not_found",
      assetId: "rec-1",
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });
});