/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestFinalizeStreamRecordings } from "./finalize-stream-recordings-client";

const fetchMock = vi.fn();

describe("requestFinalizeStreamRecordings", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends wallet auth headers with the finalize request", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true });
    const headers = {
      "x-wallet-address": "0x" + "a".repeat(40),
      "x-wallet-timestamp": "123",
      "x-wallet-signature": "0xsig",
    };

    const result = await requestFinalizeStreamRecordings("stream-1", headers);

    expect(result).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/streams/recordings/finalize",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "Content-Type": "application/json",
          "x-wallet-address": headers["x-wallet-address"],
        }),
        body: JSON.stringify({ streamId: "stream-1" }),
      }),
    );
  });

  it("returns structured failure for non-ok responses", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 403,
      statusText: "Forbidden",
      json: async () => ({ error: "Not authorized to modify this stream" }),
    });

    const result = await requestFinalizeStreamRecordings("stream-1", {});

    expect(result).toEqual({
      ok: false,
      status: 403,
      message: "Not authorized to modify this stream",
    });
  });
});