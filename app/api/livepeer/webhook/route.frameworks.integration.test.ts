import { createHmac, randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";
import { commitFrameworksWebhook } from "@/lib/video-provider/frameworks/webhook-store";
vi.mock("@/lib/video-provider/frameworks/webhook-store", () => ({commitFrameworksWebhook: vi.fn()}));
import { getVideoProvider } from "@/lib/video-provider";
import {
  markStreamLiveByStreamId,
  markStreamOfflineByStreamId,
} from "@/services/streams";
import {
  finalizeStreamRecordings,
  persistRecordingAsset,
} from "@/services/livestream-recordings";

// Keep the real route, selector, HMAC verifier and handler; replace the durable database boundary.
// Only the external provider and persistence boundaries are replaced.
vi.mock("@/lib/video-provider", () => ({ getVideoProvider: vi.fn() }));
vi.mock("@/services/streams", () => ({
  markStreamLiveByStreamId: vi.fn(),
  markStreamOfflineByStreamId: vi.fn(),
}));
vi.mock("@/services/livestream-recordings", () => ({
  persistRecordingAsset: vi.fn(),
  finalizeStreamRecordings: vi.fn(),
}));
vi.mock("@/lib/livepeer/studio-api", () => ({ getLivepeerAsset: vi.fn() }));
vi.mock("@/lib/utils/logger", () => ({
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const now = new Date("2026-11-19T15:00:00Z");
const webhookUrl = "https://example.invalid/api/livepeer/webhook";

describe("FrameWorks signed webhook route (#409)", () => {
  let signingKey: Buffer;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(now);

    signingKey = randomBytes(32);
    vi.stubEnv("VIDEO_PROVIDER", "frameworks");
    vi.stubEnv("FRAMEWORKS_WEBHOOK_SECRET", `whsec_${signingKey.toString("base64")}`);
  });

  afterEach(() => {

    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function eventBody(type = "webhook.test", data: Record<string, unknown> = {}) {
    return JSON.stringify({
      id: "evt-local-verification",
      type,
      api_version: "v1",
      created_at: now.toISOString(),
      data,
    });
  }

  function signedRequest(body: string, options: {
    sentBody?: string;
    offsetSeconds?: number;
    key?: Buffer;
    additionalSignature?: boolean;
  } = {}) {
    const timestamp = String(Math.floor(now.getTime() / 1000) + (options.offsetSeconds ?? 0));
    const signature = createHmac("sha256", options.key ?? signingKey)
      .update(`evt-local-verification.${timestamp}.${body}`)
      .digest("base64");
    return new NextRequest(webhookUrl, {
      method: "POST",
      body: options.sentBody ?? body,
      headers: {
        "Content-Type": "application/json",
        "webhook-id": "evt-local-verification",
        "webhook-timestamp": timestamp,
        "webhook-signature": `${options.additionalSignature ? "v1,invalid " : ""}v1,${signature}`,
      },
    });
  }

  function expectNoExternalWork() {
    expect(commitFrameworksWebhook).not.toHaveBeenCalled();
    expect(getVideoProvider).not.toHaveBeenCalled();
    expect(markStreamLiveByStreamId).not.toHaveBeenCalled();
    expect(markStreamOfflineByStreamId).not.toHaveBeenCalled();
    expect(persistRecordingAsset).not.toHaveBeenCalled();
    expect(finalizeStreamRecordings).not.toHaveBeenCalled();
  }

  const streamUuid = "550e8400-e29b-41d4-a716-446655440000";
  const streamNodeId = Buffer.from(`Stream:${streamUuid}`, "utf8").toString("base64");

  it("accepts the signed provider test event without contacting a provider or database", async () => {
    const response = await POST(signedRequest(eventBody("webhook.test", { endpointId: "endpoint-local" })));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expectNoExternalWork();
  });

  it("rejects byte-level tampering before any external work", async () => {
    const body = eventBody();
    const response = await POST(signedRequest(body, { sentBody: `${body}\n` }));
    expect(response.status).toBe(401);
    expectNoExternalWork();
    // A rejected attempt must not consume the event ID.
    expect((await POST(signedRequest(body))).status).toBe(200);
  });

  it.each([-301, 301])("rejects signed timestamps %i seconds from now", async (offsetSeconds) => {
    const response = await POST(signedRequest(eventBody(), { offsetSeconds }));
    expect(response.status).toBe(401);
    expectNoExternalWork();
  });

  it("rejects an otherwise valid event signed by another endpoint's key", async () => {
    const response = await POST(signedRequest(eventBody(), { key: randomBytes(32) }));
    expect(response.status).toBe(401);
    expectNoExternalWork();
  });

  it("accepts a matching signature when the header contains several signatures", async () => {
    expect((await POST(signedRequest(eventBody(), { additionalSignature: true }))).status).toBe(200);
    expectNoExternalWork();
  });

  it("does not finalize ignored recording.ready when replay is disabled", async () => {
    vi.stubEnv("FRAMEWORKS_NATIVE_REPLAY_ENABLED", undefined);
    const body = eventBody("recording.ready", {
      artifact: { artifactHash: "hash" },
    });
    expect((await POST(signedRequest(body))).status).toBe(200);
    expect(finalizeStreamRecordings).not.toHaveBeenCalled();
    expect(commitFrameworksWebhook).not.toHaveBeenCalled();
  });

  it("verifies stream.live before durable persistence without finalize", async () => {
    vi.mocked(commitFrameworksWebhook).mockResolvedValueOnce("processed").mockResolvedValueOnce("duplicate");
    const body = eventBody("stream.live", { streamId: "stream-local" });
    expect((await POST(signedRequest(body))).status).toBe(200);
    expect((await POST(signedRequest(body))).status).toBe(204);
    expect(commitFrameworksWebhook).toHaveBeenCalledTimes(2);
    expect(finalizeStreamRecordings).not.toHaveBeenCalled();
  });

  it("stream.idle maps v1 UUID to node id, finalizes, and re-finalizes on duplicate", async () => {
    vi.mocked(commitFrameworksWebhook).mockResolvedValueOnce("processed").mockResolvedValueOnce("duplicate");
    vi.mocked(finalizeStreamRecordings).mockResolvedValue({ created: 1, skipped: 0 });
    const body = eventBody("stream.idle", { streamId: streamUuid });
    expect((await POST(signedRequest(body))).status).toBe(200);
    expect((await POST(signedRequest(body))).status).toBe(204);
    expect(finalizeStreamRecordings).toHaveBeenCalledTimes(2);
    expect(finalizeStreamRecordings).toHaveBeenCalledWith(streamNodeId);
    expect(commitFrameworksWebhook).toHaveBeenCalledWith(
      expect.objectContaining({ streamId: streamNodeId, type: "stream.idle" }),
    );
  });

  it("returns 500 when stream.idle finalize fails and succeeds on duplicate retry", async () => {
    vi.mocked(commitFrameworksWebhook)
      .mockResolvedValueOnce("processed")
      .mockResolvedValueOnce("duplicate");
    vi.mocked(finalizeStreamRecordings)
      .mockRejectedValueOnce(new Error("upstream_recording_unavailable"))
      .mockResolvedValueOnce({ created: 1, skipped: 0 });
    const body = eventBody("stream.idle", { streamId: streamUuid });
    expect((await POST(signedRequest(body))).status).toBe(500);
    expect((await POST(signedRequest(body))).status).toBe(204);
    expect(finalizeStreamRecordings).toHaveBeenCalledTimes(2);
  });

  it("returns 500 when finalize cannot resolve catalog stream", async () => {
    vi.mocked(commitFrameworksWebhook).mockResolvedValue("processed");
    vi.mocked(finalizeStreamRecordings).mockResolvedValue({
      created: 0,
      skipped: 0,
      error: "Stream not found",
    });
    const body = eventBody("stream.idle", { streamId: streamUuid });
    expect((await POST(signedRequest(body))).status).toBe(500);
  });

  it("returns 401 when webhook-signature header is missing", async () => {
    const body = eventBody();
    const response = await POST(
      new NextRequest(webhookUrl, {
        method: "POST",
        body,
        headers: {
          "Content-Type": "application/json",
          "webhook-id": "evt-local-verification",
          "webhook-timestamp": String(Math.floor(now.getTime() / 1000)),
        },
      }),
    );
    expect(response.status).toBe(401);
    expectNoExternalWork();
  });

  it("returns 401 when FRAMEWORKS_WEBHOOK_SECRET is unset", async () => {
    vi.stubEnv("FRAMEWORKS_WEBHOOK_SECRET", "");
    const response = await POST(signedRequest(eventBody()));
    expect(response.status).toBe(401);
    expectNoExternalWork();
  });
  it('does not acknowledge failed storage and retries the durable transaction',async()=>{
    vi.mocked(commitFrameworksWebhook).mockRejectedValueOnce(new Error('Storage unavailable')).mockResolvedValueOnce('processed');
    const body=eventBody('stream.live',{streamId:'stream-local'});
    expect((await POST(signedRequest(body))).status).toBe(500);
    expect((await POST(signedRequest(body))).status).toBe(200);
  });
  it('processes production FrameWorks events locally after cutover without forwarding them to staging',async()=>{
    vi.stubEnv('VERCEL_ENV','production');
    const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
    vi.mocked(commitFrameworksWebhook).mockResolvedValueOnce('processed');
    const response=await POST(signedRequest(eventBody('stream.live',{streamId:'production-stream'})));
    expect(response.status).toBe(200);
    expect(commitFrameworksWebhook).toHaveBeenCalledWith(expect.objectContaining({streamId:'production-stream',type:'stream.live'}));
    expect(fetcher).not.toHaveBeenCalled();
  });
});
