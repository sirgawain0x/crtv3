import { createHmac } from "crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logger = vi.hoisted(() => ({
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/utils/logger", () => ({
  serverLogger: logger,
}));

vi.mock("@/lib/video-provider/config", () => ({
  resolveVideoProviderId: () => "livepeer",
}));

vi.mock("@/lib/webhooks/frameworks-staging-relay", () => ({
  relayFrameworksWebhookToStaging: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/services/streams", () => ({
  markStreamLiveByStreamId: vi.fn(),
  markStreamOfflineByStreamId: vi.fn(),
}));

const mocks = vi.hoisted(() => ({
  getAsset: vi.fn(),
  persist: vi.fn(),
  finalize: vi.fn(),
}));

vi.mock("@/lib/livepeer/studio-api", () => ({
  getLivepeerAsset: mocks.getAsset,
}));

vi.mock("@/services/livestream-recordings", () => ({
  persistRecordingAsset: mocks.persist,
  finalizeStreamRecordings: mocks.finalize,
}));

import { POST } from "./route";
import { LIVEPEER_WEBHOOK_SECRET_MISSING_LOG } from "@/lib/livepeer/livepeer-webhook-secret";
import { resetLivepeerWebhookSecretMissingLogForTests } from "@/lib/livepeer/livepeer-webhook-secret";

function signedRequest(body: string, secret: string) {
  const timestamp = "1700000000";
  const sig = createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex");
  return new Request("https://example.com/api/livepeer/webhook", {
    method: "POST",
    body,
    headers: { "Livepeer-Signature": `t=${timestamp},v1=${sig}` },
  });
}

describe("POST /api/livepeer/webhook security", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    logger.error.mockReset();
    resetLivepeerWebhookSecretMissingLogForTests();
    vi.stubEnv("LIVEPEER_WEBHOOK_SECRET", "webhook-secret");
    mocks.persist.mockResolvedValue({ outcome: "skipped", reason: "test" });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetLivepeerWebhookSecretMissingLogForTests();
  });

  it("returns 401 when LIVEPEER_WEBHOOK_SECRET is unset and logs diagnosable error", async () => {
    vi.stubEnv("LIVEPEER_WEBHOOK_SECRET", "");
    const body = JSON.stringify({ event: "stream.started", streamId: "s1" });
    const response = await POST(
      new Request("https://example.com/api/livepeer/webhook", {
        method: "POST",
        body,
        headers: { "Livepeer-Signature": "t=1,v1=abc" },
      }),
    );
    expect(response.status).toBe(401);
    expect(mocks.persist).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(LIVEPEER_WEBHOOK_SECRET_MISSING_LOG);
  });

  it("returns 401 for unsigned requests when secret is set", async () => {
    const response = await POST(
      new Request("https://example.com/api/livepeer/webhook", {
        method: "POST",
        body: JSON.stringify({ event: "stream.started" }),
      }),
    );
    expect(response.status).toBe(401);
  });

  it("asset.ready returns 200 when Studio refetch is 404", async () => {
    mocks.getAsset.mockResolvedValue(null);
    const body = JSON.stringify({
      event: "asset.ready",
      asset: { id: "missing-asset" },
    });
    const response = await POST(signedRequest(body, "webhook-secret"));
    expect(response.status).toBe(200);
    expect(mocks.persist).not.toHaveBeenCalled();
  });

  it.each([
    ["503", new Error("Failed to fetch Livepeer asset (transient): 503 unavailable")],
    ["429", new Error("Failed to fetch Livepeer asset (transient): 429 rate limited")],
  ])(
    "asset.ready returns 500 when Studio refetch fails with %s",
    async (_label, error) => {
      mocks.getAsset.mockRejectedValue(error);
      const body = JSON.stringify({
        event: "asset.ready",
        asset: { id: "asset-real" },
      });
      const response = await POST(signedRequest(body, "webhook-secret"));
      expect(response.status).toBe(500);
      expect(mocks.persist).not.toHaveBeenCalled();
    },
  );

  it("asset.ready persists only the Studio-refetched asset, not forged payload fields", async () => {
    const studioAsset = {
      id: "asset-real",
      playbackId: "studio-play",
      status: { phase: "ready" },
      source: { type: "recording", sessionId: "sess-real" },
    };
    mocks.getAsset.mockResolvedValue(studioAsset);

    const body = JSON.stringify({
      event: "asset.ready",
      streamId: "forged-stream",
      asset: {
        id: "asset-real",
        playbackId: "forged-play",
        source: { type: "recording", streamId: "forged-stream" },
        creatorId: { type: "unverified", value: "0x" + "b".repeat(40) },
      },
    });

    const response = await POST(signedRequest(body, "webhook-secret"));
    expect(response.status).toBe(200);
    expect(mocks.getAsset).toHaveBeenCalledWith("asset-real");
    expect(mocks.persist).toHaveBeenCalledWith(studioAsset, {
      provenance: "livepeer-studio",
    });
  });
});