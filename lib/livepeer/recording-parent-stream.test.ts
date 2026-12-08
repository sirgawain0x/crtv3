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

  it("uses webhook stream hint when present", async () => {
    await expect(
      resolveParentStreamIdForRecording(
        { id: "a", source: { type: "recording", sessionId } },
        streamId,
      ),
    ).resolves.toEqual({ streamId, source: "webhook_hint" });
    expect(mocks.getSession).not.toHaveBeenCalled();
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

  it("uses streamId on recording source without session lookup", async () => {
    await expect(
      resolveParentStreamIdForRecording({
        id: "fw-rec",
        source: { type: "recording", streamId },
      }),
    ).resolves.toEqual({ streamId, source: "frameworks_stream_id" });
    expect(mocks.getSession).not.toHaveBeenCalled();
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