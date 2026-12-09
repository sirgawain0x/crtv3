// @vitest-environment jsdom
/* global globalThis */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Asset } from "livepeer/models/components";

vi.mock("@/hooks/useIsVideoAdmin", () => ({
  useIsVideoAdmin: () => false,
}));

vi.mock("@/hooks/useMediaQuery", () => ({
  useMediaQuery: () => true,
}));

vi.mock("@/lib/hooks/metokens/useCreatorProfile", () => ({
  useCreatorProfile: () => ({ profile: null }),
}));

vi.mock("@/components/User/MembershipVerifiedBadge", () => ({
  MembershipVerifiedBadge: () => null,
}));

vi.mock("@/lib/hooks/livepeer/useDetailPlaybackSources", () => ({
  getDetailPlaybackSource: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/lib/utils/video-assets-client", () => ({
  fetchVideoAssetByPlaybackId: vi.fn().mockResolvedValue(null),
}));

vi.mock("./VideoThumbnail", () => ({
  default: () => <div data-testid="video-thumb" />,
}));

vi.mock("./ShareDialog", () => ({
  ShareDialog: () => null,
}));

vi.mock("./VideoBuyButton", () => ({
  VideoBuyButton: () => null,
}));

vi.mock("./VideoViewMetrics", () => ({
  default: () => null,
}));

import VideoCard from "./VideoCard";

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("VideoCard equal-height layout", () => {
  it("stretches to full grid cell height and reserves vertical space when views are hidden", async () => {
    const asset = {
      id: "asset-1",
      name: "Test Card",
      playbackId: "pb-1",
      status: { phase: "ready" },
      creatorId: { value: "0x1111111111111111111111111111111111111111" },
      views_count: 0,
      dbStatus: "published",
    } as unknown as Asset;

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <VideoCard asset={asset} playbackSources={null} />
        </QueryClientProvider>,
      );
    });

    const outer = container.firstElementChild as HTMLElement;
    expect(outer.className).toContain("h-full");

    const card = outer.firstElementChild as HTMLElement;
    expect(card.className).toContain("flex");
    expect(card.className).toContain("h-full");
    expect(card.className).toContain("flex-col");

    const viewsRow = container.querySelector(".min-h-5");
    expect(viewsRow).not.toBeNull();

    // Only the content area may grow: if the header wrapper also grew, extra
    // space would split above the thumbnail and misalign thumbnails in a row.
    const headerWrapper = card.firstElementChild as HTMLElement;
    expect(headerWrapper.className).not.toMatch(/(^|\s)flex-1(\s|$)/);
    expect(viewsRow?.parentElement?.className).toContain("flex-1");
  });
});
