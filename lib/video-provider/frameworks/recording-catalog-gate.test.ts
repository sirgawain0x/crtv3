import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/video-provider/frameworks/vod-policy", () => ({
  secureFrameworksVod: vi.fn(),
}));

import { mergeFrameworksRecordingGate } from "./recording-catalog-gate";

describe("mergeFrameworksRecordingGate", () => {
  it("inherits parent stream gate when video row is ungated", () => {
    expect(
      mergeFrameworksRecordingGate(null, {
        creator_id: "0x1",
        playback_id: "p",
        requires_metoken: true,
        metoken_price: 2,
      }),
    ).toEqual({ requires_metoken: true, metoken_price: 2 });
  });

  it("tightens gate when an existing row already requires metoken", () => {
    expect(
      mergeFrameworksRecordingGate(
        { requires_metoken: true, metoken_price: 5 },
        {
          creator_id: "0x1",
          playback_id: "p",
          requires_metoken: true,
          metoken_price: 2,
        },
      ),
    ).toEqual({ requires_metoken: true, metoken_price: 5 });
  });
});