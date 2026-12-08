import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();

vi.mock("@/lib/utils/logger", () => ({
  serverLogger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));

describe("livepeerVideoProvider.assets.get", () => {
  beforeEach(() => {
    vi.stubEnv("VIDEO_PROVIDER", "livepeer");
    vi.stubEnv("LIVEPEER_FULL_API_KEY", "test-key");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("returns null on 404", async () => {
    fetchMock.mockResolvedValue({ status: 404, ok: false });
    const { getVideoProvider, resetVideoProviderForTests } = await import("./index");
    resetVideoProviderForTests();
    await expect(getVideoProvider().assets.get("asset-1")).resolves.toBeNull();
  });

  it("throws on transient 503", async () => {
    fetchMock.mockResolvedValue({
      status: 503,
      ok: false,
      text: async () => "unavailable",
    });
    const { getVideoProvider, resetVideoProviderForTests } = await import("./index");
    resetVideoProviderForTests();
    await expect(getVideoProvider().assets.get("asset-1")).rejects.toThrow(
      /transient.*503/,
    );
  });

  it("throws on 429", async () => {
    fetchMock.mockResolvedValue({
      status: 429,
      ok: false,
      text: async () => "rate limited",
    });
    const { getVideoProvider, resetVideoProviderForTests } = await import("./index");
    resetVideoProviderForTests();
    await expect(getVideoProvider().assets.get("asset-1")).rejects.toThrow(/429/);
  });
});