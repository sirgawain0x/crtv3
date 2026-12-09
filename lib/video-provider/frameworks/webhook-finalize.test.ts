import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  finalize: vi.fn(),
}));

vi.mock("@/services/livestream-recordings", () => ({
  finalizeStreamRecordings: mocks.finalize,
}));

import {
  finalizeFrameworksWebhookEvent,
  resolveFrameworksWebhookStreamNodeId,
} from "./webhook-finalize";

const uuid = "550e8400-e29b-41d4-a716-446655440000";
const nodeId = Buffer.from(`Stream:${uuid}`, "utf8").toString("base64");

describe("resolveFrameworksWebhookStreamNodeId", () => {
  it("maps public v1 UUID stream ids to node ids", () => {
    expect(resolveFrameworksWebhookStreamNodeId({ streamId: uuid })).toBe(nodeId);
  });
});

describe("finalizeFrameworksWebhookEvent", () => {
  it("throws when catalog stream is missing", async () => {
    mocks.finalize.mockResolvedValue({ created: 0, skipped: 0, error: "Stream not found" });
    await expect(
      finalizeFrameworksWebhookEvent({
        id: "evt-1",
        type: "stream.idle",
        data: { streamId: uuid },
      }),
    ).rejects.toThrow("Stream not found");
    expect(mocks.finalize).toHaveBeenCalledWith(nodeId);
  });
});