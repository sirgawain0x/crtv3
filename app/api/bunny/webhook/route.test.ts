import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const receiptMaybeSingleMock = vi.fn();
const receiptInsertMock = vi.fn();
const videoMaybeSingleMock = vi.fn();
const videoUpdateEqMock = vi.fn();
const videoUpdateMock = vi.fn(() => ({ eq: videoUpdateEqMock }));

vi.mock("@/lib/sdk/supabase/service", () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      if (table === "bunny_webhook_receipts") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: receiptMaybeSingleMock,
            }),
          }),
          insert: receiptInsertMock,
        };
      }
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: videoMaybeSingleMock,
          }),
        }),
        update: videoUpdateMock,
      };
    },
  }),
}));

import { POST } from "./route";

const READ_ONLY_KEY = "read-only-library-key";

function makeSignedRequest(
  payload: unknown,
  opts?: {
    key?: string;
    rawBody?: string;
    version?: string;
    algorithm?: string;
    signatureOverride?: string;
  },
) {
  const rawBody = opts?.rawBody ?? JSON.stringify(payload);
  const sig =
    opts?.signatureOverride ??
    crypto
      .createHmac("sha256", opts?.key ?? READ_ONLY_KEY)
      .update(Buffer.from(rawBody, "utf8"))
      .digest("hex");

  return new NextRequest("https://tv.creativeplatform.xyz/api/bunny/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-bunnystream-signature": sig,
      "x-bunnystream-signature-version": opts?.version ?? "v1",
      "x-bunnystream-signature-algorithm": opts?.algorithm ?? "hmac-sha256",
    },
    body: rawBody,
  });
}

describe("POST /api/bunny/webhook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("BUNNY_STREAM_LIBRARY_ID", "777");
    vi.stubEnv("BUNNY_STREAM_API_KEY", "api-secret");
    vi.stubEnv("BUNNY_STREAM_READ_ONLY_API_KEY", READ_ONLY_KEY);
    vi.stubEnv("BUNNY_STREAM_CDN_HOSTNAME", "vz-demo.b-cdn.net");
    receiptMaybeSingleMock.mockResolvedValue({ data: null, error: null });
    receiptInsertMock.mockResolvedValue({ error: null });
    videoUpdateEqMock.mockResolvedValue({ error: null });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("fails closed with 503 when BUNNY_STREAM_READ_ONLY_API_KEY is unset", async () => {
    vi.stubEnv("BUNNY_STREAM_READ_ONLY_API_KEY", "");
    const req = makeSignedRequest({ VideoLibraryId: 777, VideoGuid: "vid-1", Status: 3 });
    const res = await POST(req);
    expect(res.status).toBe(503);
  });

  it("rejects bad signature, version, or algorithm with 401", async () => {
    const payload = { VideoLibraryId: 777, VideoGuid: "vid-1", Status: 3 };

    const badSig = await POST(makeSignedRequest(payload, { key: "wrong-key" }));
    expect(badSig.status).toBe(401);

    const badVersion = await POST(makeSignedRequest(payload, { version: "v2" }));
    expect(badVersion.status).toBe(401);

    const badAlgo = await POST(makeSignedRequest(payload, { algorithm: "hmac-sha1" }));
    expect(badAlgo.status).toBe(401);

    const nonHex = await POST(makeSignedRequest(payload, { signatureOverride: "not-hex" }));
    expect(nonHex.status).toBe(401);
  });

  it("rejects mismatched VideoLibraryId with 403", async () => {
    const req = makeSignedRequest({ VideoLibraryId: 888, VideoGuid: "vid-1", Status: 3 });
    const res = await POST(req);
    expect(res.status).toBe(403);
  });

  it("verifies raw request bytes including whitespace formatting", async () => {
    const rawBody = '{  "VideoLibraryId": 777,  "VideoGuid": "vid-1",  "Status": 1  }';
    const req = makeSignedRequest(null, { rawBody });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, status: "processing" });
  });

  it("deduplicates duplicate deliveries without calling Bunny REST API", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    receiptMaybeSingleMock.mockResolvedValueOnce({
      data: { event_key: "evt-123" },
      error: null,
    });

    const req = makeSignedRequest({
      VideoLibraryId: 777,
      VideoGuid: "vid-1",
      Status: 3,
      EventId: "evt-123",
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(videoUpdateMock).not.toHaveBeenCalled();
  });

  it("ignores non-playable/out-of-order webhook statuses and records receipt", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    for (const status of [1, 2]) {
      const req = makeSignedRequest({
        VideoLibraryId: 777,
        VideoGuid: "vid-1",
        Status: status,
      });
      const res = await POST(req);
      expect(res.status).toBe(200);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(videoUpdateMock).not.toHaveBeenCalled();
    expect(receiptInsertMock).toHaveBeenCalledTimes(2);
  });

  it("backfills duration and empty thumbnail_url on webhook status 3 when REST status is 4 (Finished)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          guid: "vid-1",
          status: 4,
          length: 149.6,
          thumbnailFileName: "thumb_0.jpg",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    videoMaybeSingleMock.mockResolvedValueOnce({
      data: { id: 42, duration: null, thumbnail_url: "" },
      error: null,
    });

    const req = makeSignedRequest({
      VideoLibraryId: 777,
      VideoGuid: "vid-1",
      Status: 3,
      EventId: "evt-finished",
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(videoUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        duration: 150,
        thumbnail_url: "https://vz-demo.b-cdn.net/vid-1/thumb_0.jpg",
      }),
    );
    expect(videoUpdateEqMock).toHaveBeenCalledWith("id", 42);
    expect(receiptInsertMock).toHaveBeenCalledWith({
      event_key: "evt-finished",
      video_guid: "vid-1",
      status: 3,
    });
  });

  it("does not overwrite existing duration or thumbnail_url when REST status is still 3 (Transcoding) on webhook status 4", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          guid: "vid-1",
          status: 3,
          length: 140,
          thumbnailFileName: "thumb_0.jpg",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    videoMaybeSingleMock.mockResolvedValueOnce({
      data: {
        id: 42,
        duration: 150,
        thumbnail_url: "https://api.grove.storage/ipfs/custom-thumb",
      },
      error: null,
    });

    const req = makeSignedRequest({
      VideoLibraryId: 777,
      VideoGuid: "vid-1",
      Status: 4,
      EventId: "evt-res-finished",
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, matched: true, updated: false });
    expect(videoUpdateMock).not.toHaveBeenCalled();
  });
});
