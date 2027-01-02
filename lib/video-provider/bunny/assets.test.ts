import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bunnyRestStatusLabel, mapBunnyStatusToPhase } from "./api";
import { BUNNY_TUS_ENDPOINT, bunnyAssets } from "./assets";
import { VideoProviderNotConfiguredError } from "../errors";

describe("Bunny Stream assets adapter", () => {
  beforeEach(() => {
    vi.stubEnv("BUNNY_STREAM_LIBRARY_ID", "999");
    vi.stubEnv("BUNNY_STREAM_API_KEY", "bunny-secret-key");
    vi.stubEnv("BUNNY_STREAM_CDN_HOSTNAME", "vz-test.b-cdn.net");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("maps Bunny REST API status codes 0..6 distinctly from webhook codes", () => {
    expect(mapBunnyStatusToPhase(0)).toEqual({ phase: "processing" });
    expect(mapBunnyStatusToPhase(1)).toEqual({ phase: "processing" });
    expect(mapBunnyStatusToPhase(2)).toEqual({ phase: "processing" });
    expect(mapBunnyStatusToPhase(3)).toEqual({ phase: "processing" });
    expect(bunnyRestStatusLabel(3)).toBe("transcoding");
    expect(mapBunnyStatusToPhase(4)).toEqual({ phase: "ready" });
    expect(bunnyRestStatusLabel(4)).toBe("finished");
    expect(mapBunnyStatusToPhase(5)).toEqual({ phase: "failed" });
    expect(mapBunnyStatusToPhase(6)).toEqual({ phase: "failed" });
  });

  it("creates a Bunny video and returns signed TUS upload metadata", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ guid: "bunny-guid-1", title: "My Video" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const res = (await bunnyAssets.create({ name: "My Video" })) as {
      data: {
        asset: { id: string; playbackId: string; status: { phase: string }; name: string };
        tusEndpoint: string;
        tusHeaders: Record<string, string>;
      };
    };

    expect(fetchMock).toHaveBeenCalledWith(
      "https://video.bunnycdn.com/library/999/videos",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ AccessKey: "bunny-secret-key" }),
      }),
    );
    expect(res.data.asset).toEqual({
      id: "bunny-guid-1",
      playbackId: "bunny-guid-1",
      status: { phase: "waiting" },
      name: "My Video",
    });
    expect(res.data.tusEndpoint).toBe(BUNNY_TUS_ENDPOINT);
    expect(res.data.tusHeaders.VideoId).toBe("bunny-guid-1");
    expect(res.data.tusHeaders.LibraryId).toBe("999");
    expect(res.data.tusHeaders.AuthorizationSignature).toMatch(/^[0-9a-f]{64}$/);
  });

  it("gets a video and returns null on HTTP 404", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ guid: "bunny-guid-2", title: "Ready Vid", status: 4, length: 124.7 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(new Response("not found", { status: 404 }));

    const found = await bunnyAssets.getById("bunny-guid-2");
    expect(found).toEqual({
      asset: expect.objectContaining({
        id: "bunny-guid-2",
        playbackId: "bunny-guid-2",
        name: "Ready Vid",
        videoSpec: { duration: 125 },
        status: { phase: "ready" },
        providerProcessingStatus: "finished",
      }),
    });

    expect(await bunnyAssets.get("missing-guid")).toBeNull();
  });

  it("deletes a video cleanly", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 200 }));

    await bunnyAssets.delete("bunny-guid-3");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://video.bunnycdn.com/library/999/videos/bunny-guid-3",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("throws VideoProviderNotConfiguredError when credentials are missing", async () => {
    vi.stubEnv("BUNNY_STREAM_API_KEY", "");
    await expect(bunnyAssets.create({ name: "No Key" })).rejects.toBeInstanceOf(
      VideoProviderNotConfiguredError,
    );
  });
});
