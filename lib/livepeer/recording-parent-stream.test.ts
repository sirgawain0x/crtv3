import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
}));

vi.mock("@/lib/livepeer/studio-session", () => ({
  getLivepeerSessionOrNull: mocks.getSession,
}));

import { resolveParentStreamIdForRecording } from "./recording-parent-stream";

const streamId = "parent-stream-1";
const sessionId = "sess-rec-1";

describe("resolveParentStreamIdForRecording", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("ignores forged streamId on Livepeer-shaped assets and resolves via session", async () => {
    mocks.getSession.mockResolvedValue({ id: sessionId, parentId: streamId });
    await expect(
      resolveParentStreamIdForRecording({
        id: "rec-asset",
        source: { type: "recording", sessionId, streamId: "forged-stream" },
      }),
    ).resolves.toEqual({ streamId, source: "recording_session" });
    expect(mocks.getSession).toHaveBeenCalledWith(sessionId);
  });

  it("resolves parent stream from recording sessionId via Session.parentId", async () => {
    mocks.getSession.mockResolvedValue({ id: sessionId, parentId: streamId });
    await expect(
      resolveParentStreamIdForRecording({
        id: "rec-asset",
        source: { type: "recording", sessionId },
      }),
    ).resolves.toEqual({ streamId, source: "recording_session" });
  });

  it("uses streamId only for frameworks-provider provenance", async () => {
    await expect(
      resolveParentStreamIdForRecording(
        {
          id: "fw-rec",
          source: { type: "recording", streamId },
        },
        { provenance: "frameworks-provider" },
      ),
    ).resolves.toEqual({ streamId, source: "frameworks_stream_id" });
    expect(mocks.getSession).not.toHaveBeenCalled();
  });

  it("rejects streamId-only Livepeer summaries without sessionId", async () => {
    await expect(
      resolveParentStreamIdForRecording(
        {
          id: "fw-rec",
          source: { type: "recording", streamId },
        },
        { provenance: "livepeer-studio" },
      ),
    ).resolves.toEqual({ streamId: null, reason: "recording_missing_session_id" });
  });

  it("returns explicit reason when session parent is missing", async () => {
    mocks.getSession.mockResolvedValue({ id: sessionId });
    await expect(
      resolveParentStreamIdForRecording({
        id: "rec-asset",
        source: { type: "recording", sessionId },
      }),
    ).resolves.toEqual({
      streamId: null,
      reason: "session_missing_parent_stream_id",
    });
  });
});