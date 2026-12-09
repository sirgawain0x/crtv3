import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/video-provider", () => {
  it("returns the configured provider", async () => {
    vi.stubEnv("VIDEO_PROVIDER", "frameworks");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ provider: "frameworks" });
    expect(res.headers.get("Cache-Control")).toContain("public");
  });

  it("defaults to livepeer when unset or invalid", async () => {
    vi.stubEnv("VIDEO_PROVIDER", "");
    expect(await (await GET()).json()).toEqual({ provider: "livepeer" });

    vi.stubEnv("VIDEO_PROVIDER", "bogus");
    expect(await (await GET()).json()).toEqual({ provider: "livepeer" });
  });
});
