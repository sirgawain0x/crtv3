// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { PLAYBACK_SOURCE_FRESH_MS } from "@/lib/utils/playback-prefetch";
import { TopVideos } from "./TopVideos";

const sign = vi.hoisted(() => vi.fn());
vi.mock("@/lib/video-provider/frameworks/playback-session", () => ({
  fetchFrameworksPlaybackSession: sign,
}));
vi.mock("@/context/context", () => ({
  HERO_VIDEO_ASSET_ID: "hero",
  LIVEPEER_HERO_PLAYBACK_ID: "hero",
}));
vi.mock("@/lib/utils/published-videos-client", () => ({
  fetchPublishedVideos: async () => ({
    data: [{ asset_id: "asset", playback_id: "clip", title: "Clip" }],
  }),
}));
vi.mock("@/components/ui/carousel", () => ({
  Carousel: "div", CarouselContent: "div", CarouselItem: "div",
  CarouselNext: "button", CarouselPrevious: "button",
}));
vi.mock("@/components/Videos/VideoThumbnail", () => ({
  default: ({ prefetchOnVisible = true, onRequestPlayback }: {
    prefetchOnVisible?: boolean;
    onRequestPlayback: () => void;
  }) => (
    <button data-prefetch={prefetchOnVisible} onClick={onRequestPlayback}>
      Play
    </button>
  ),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("only signs on intent and reuses a fresh trending session across interactions", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  sign.mockResolvedValue({ contentId: "clip", viewerJwt: "token" });
  try {
    await act(async () => root.render(<TopVideos videoProvider="frameworks" />));
    const button = container.querySelector<HTMLButtonElement>("button[data-prefetch]")!;
    expect(button.dataset.prefetch).toBe("false");
    expect(sign).not.toHaveBeenCalled();
    await act(async () => {
      button.click();
      button.click();
    });
    await act(async () => button.click());
    expect(sign).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(now + PLAYBACK_SOURCE_FRESH_MS);
    await act(async () => button.click());
    expect(sign).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
  }
});
