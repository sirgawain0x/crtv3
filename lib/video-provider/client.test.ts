import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getClientVideoProvider,
  getClientVodProvider,
  resetClientVideoProviderForTests,
} from "./client";

afterEach(() => {
  resetClientVideoProviderForTests();
  vi.unstubAllGlobals();
});

describe("getClientVideoProvider", () => {
  it("returns the frameworks provider and caches it", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ provider: "frameworks" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getClientVideoProvider()).resolves.toBe("frameworks");
    await expect(getClientVideoProvider()).resolves.toBe("frameworks");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to livepeer on error responses and network failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("oops", { status: 500 })),
    );
    await expect(getClientVideoProvider()).resolves.toBe("livepeer");

    resetClientVideoProviderForTests();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    await expect(getClientVideoProvider()).resolves.toBe("livepeer");
  });

  it("returns vodProvider from shared cache and falls back to provider", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ provider: "frameworks", vodProvider: "bunny" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getClientVodProvider()).resolves.toBe("bunny");
    await expect(getClientVideoProvider()).resolves.toBe("frameworks");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resetClientVideoProviderForTests();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ provider: "frameworks" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    await expect(getClientVodProvider()).resolves.toBe("frameworks");
  });
});
