import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/sdk/livepeer/studioAuth", () => ({
  livepeerStudioApiBaseUrl: () => "https://livepeer.studio",
  resolveLivepeerStudioAuthToken: () => "test-token",
}));

import {
  getLivepeerSessionOrNull,
  livepeerSessionRequestUrl,
} from "./studio-session";

describe("livepeerSessionRequestUrl", () => {
  it("uses the /api/session/{id} Studio API path", () => {
    expect(livepeerSessionRequestUrl("sess-abc")).toBe(
      "https://livepeer.studio/api/session/sess-abc",
    );
  });
});

describe("getLivepeerSessionOrNull", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns null only on HTTP 404", async () => {
    fetchMock.mockResolvedValue({ status: 404, ok: false });
    await expect(getLivepeerSessionOrNull("sess-1")).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://livepeer.studio/api/session/sess-1",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer test-token" }),
      }),
    );
  });

  it("throws on 5xx instead of treating as not found", async () => {
    fetchMock.mockResolvedValue({
      status: 503,
      ok: false,
      text: async () => "unavailable",
    });
    await expect(getLivepeerSessionOrNull("sess-1")).rejects.toThrow(/503/);
  });
});