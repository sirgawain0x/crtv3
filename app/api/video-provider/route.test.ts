import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/video-provider", () => {
  it("returns the configured provider and vodProvider", async () => {
    vi.stubEnv("VIDEO_PROVIDER", "frameworks");
    vi.stubEnv("VOD_PROVIDER", "");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ provider: "frameworks", vodProvider: "frameworks" });
    expect(res.headers.get("Cache-Control")).toContain("public");
  });

  it("reports VOD_PROVIDER override separately from live VIDEO_PROVIDER", async () => {
    vi.stubEnv("VIDEO_PROVIDER", "frameworks");
    vi.stubEnv("VOD_PROVIDER", "bunny");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ provider: "frameworks", vodProvider: "bunny" });
  });

  it("defaults to livepeer when unset or invalid", async () => {
    vi.stubEnv("VIDEO_PROVIDER", "");
    vi.stubEnv("VOD_PROVIDER", "");
    expect(await (await GET()).json()).toEqual({ provider: "livepeer", vodProvider: "livepeer" });

    vi.stubEnv("VIDEO_PROVIDER", "bogus");
    expect(await (await GET()).json()).toEqual({ provider: "livepeer", vodProvider: "livepeer" });
  });
});
