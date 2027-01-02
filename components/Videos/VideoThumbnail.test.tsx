// @vitest-environment jsdom
/* global globalThis */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement("img", { ...props, "data-testid": "mock-next-image" }),
}));

vi.mock("@/components/Player/Player", () => ({
  Player: ({ playbackId }: { playbackId?: string }) => (
    <div data-testid="legacy-player" data-playback-id={playbackId ?? ""} />
  ),
  PlayerLoading: ({ title }: { title?: string }) => (
    <div data-testid="player-loading">{title ?? ""}</div>
  ),
}));

vi.mock("@/components/Player/CreativeFrameworksPlayer", () => ({
  CreativeFrameworksPlayer: ({
    contentId,
    viewerJwt,
    playOnMount,
  }: {
    contentId: string;
    viewerJwt?: string | null;
    playOnMount?: boolean;
  }) => (
    <div
      data-testid="frameworks-player"
      data-content-id={contentId}
      data-viewer-jwt={viewerJwt ?? ""}
      data-play-on-mount={playOnMount ? "true" : "false"}
    />
  ),
}));

vi.mock("@/components/ui/gateway-image", () => ({
  GatewayImage: ({
    src,
    alt,
    onLoad,
    onError,
    className,
  }: {
    src: string;
    alt: string;
    onLoad?: () => void;
    onError?: () => void;
    className?: string;
  }) => (
    <img
      data-testid="gateway-image"
      src={src}
      alt={alt}
      onLoad={onLoad}
      onError={onError}
      className={className}
    />
  ),
}));

vi.mock("@/lib/utils/video-assets-client", () => ({
  fetchVideoAssetByPlaybackId: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/utils/thumbnail", () => ({
  getThumbnailUrl: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/utils/logger", () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import VideoThumbnail from "./VideoThumbnail";

type ObserverCallback = (entries: Array<{ isIntersecting: boolean }>) => void;

let root: Root;
let container: HTMLDivElement;
let observerCallbacks: ObserverCallback[];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  observerCallbacks = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      callback: ObserverCallback;
      constructor(callback: ObserverCallback) {
        this.callback = callback;
        observerCallbacks.push(callback);
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );

  // jsdom does not implement media playback; the preview loop calls play()/pause().
  window.HTMLMediaElement.prototype.play = vi
    .fn()
    .mockResolvedValue(undefined) as never;
  window.HTMLMediaElement.prototype.pause = vi.fn() as never;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderThumbnail(
  props: Partial<React.ComponentProps<typeof VideoThumbnail>> = {},
) {
  await act(async () => {
    root.render(
      <VideoThumbnail
        playbackId="pb-1"
        src={null}
        title="Test Video"
        initialThumbnailUrl="https://cdn.example/thumb.jpg"
        {...props}
      />,
    );
  });
}

async function clickThumbnail() {
  const thumb = container.firstElementChild as HTMLElement;
  await act(async () => {
    thumb.click();
  });
}

async function hoverThumbnail(enter: boolean) {
  const thumb = container.firstElementChild as HTMLElement;
  await act(async () => {
    thumb.dispatchEvent(
      new MouseEvent(enter ? "mouseover" : "mouseout", { bubbles: true }),
    );
  });
}

function fireIntersection(isIntersecting: boolean) {
  for (const callback of observerCallbacks) {
    callback([{ isIntersecting }]);
  }
}

describe("VideoThumbnail click-to-play provider", () => {
  it("renders the FrameWorks player when provider is frameworks with a session", async () => {
    await renderThumbnail({
      videoProvider: "frameworks",
      frameworksSession: { contentId: "fw-1", viewerJwt: "jwt-1" },
    });

    await clickThumbnail();

    const player = container.querySelector('[data-testid="frameworks-player"]');
    expect(player).not.toBeNull();
    expect(player?.getAttribute("data-content-id")).toBe("fw-1");
    expect(player?.getAttribute("data-viewer-jwt")).toBe("jwt-1");
    expect(player?.getAttribute("data-play-on-mount")).toBe("true");
    expect(container.querySelector('[data-testid="legacy-player"]')).toBeNull();
  });

  it("renders the legacy Livepeer player by default with src", async () => {
    await renderThumbnail({
      src: [{ type: "hls", src: "https://livepeercdn.studio/hls/abc/index.m3u8" } as never],
    });

    await clickThumbnail();

    expect(
      container.querySelector('[data-testid="legacy-player"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="frameworks-player"]'),
    ).toBeNull();
  });

  it("shows a centered spinner over the thumbnail while a frameworks session is being fetched", async () => {
    await renderThumbnail({
      videoProvider: "frameworks",
      frameworksSession: null,
      playbackLoading: true,
    });

    await clickThumbnail();

    const status = container.querySelector('[role="status"]');
    expect(status).not.toBeNull();
    expect(status?.textContent).toContain("Loading video");
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "https://cdn.example/thumb.jpg",
    );
  });
});

describe("VideoThumbnail hover preview provider", () => {
  it("plays the FrameWorks player on hover when a session is present", async () => {
    const onRequestPlayback = vi.fn();
    await renderThumbnail({
      enablePreview: true,
      videoProvider: "frameworks",
      frameworksSession: { contentId: "fw-1", viewerJwt: "jwt-1" },
      onRequestPlayback,
    });

    await hoverThumbnail(true);

    expect(onRequestPlayback).toHaveBeenCalledTimes(1);
    const player = container.querySelector('[data-testid="frameworks-player"]');
    expect(player).not.toBeNull();
    expect(player?.getAttribute("data-content-id")).toBe("fw-1");
    expect(container.querySelector("video")).toBeNull();

    await hoverThumbnail(false);
    expect(
      container.querySelector('[data-testid="frameworks-player"]'),
    ).toBeNull();
  });

  it("keeps the thumbnail on hover when no frameworks session is available", async () => {
    await renderThumbnail({
      enablePreview: true,
      videoProvider: "frameworks",
      frameworksSession: null,
    });

    await hoverThumbnail(true);

    expect(
      container.querySelector('[data-testid="frameworks-player"]'),
    ).toBeNull();
    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector('[data-testid="gateway-image"]')).not.toBeNull();
  });

  it("resets image loading on thumbnail change without getting stuck on the skeleton", async () => {
    const renderUrl = (initialThumbnailUrl: string) =>
      act(async () => {
        root.render(
          <VideoThumbnail
            playbackId="pb-1"
            src={null}
            title="Test Video"
            initialThumbnailUrl={initialThumbnailUrl}
          />,
        );
      });

    await renderUrl("https://cdn.example/thumb-a.jpg");
    const image = () =>
      container.querySelector('[data-testid="gateway-image"]') as HTMLElement;
    expect(image().className).toContain("opacity-0");
    expect(container.querySelector(".animate-pulse")).not.toBeNull();

    // Cached image loads immediately.
    await act(async () => {
      image().dispatchEvent(new Event("load"));
    });
    expect(image().className).toContain("opacity-100");
    expect(container.querySelector(".animate-pulse")).toBeNull();

    // New thumbnail URL resets to loading (skeleton), then loads cleanly —
    // never stuck, even if load fires before passive effects.
    await renderUrl("https://cdn.example/thumb-b.jpg");
    expect(image().className).toContain("opacity-0");
    expect(container.querySelector(".animate-pulse")).not.toBeNull();

    await act(async () => {
      image().dispatchEvent(new Event("load"));
    });
    expect(image().className).toContain("opacity-100");
    expect(container.querySelector(".animate-pulse")).toBeNull();
  });

  it("keeps the MP4 hover preview on the livepeer path", async () => {
    await renderThumbnail({
      enablePreview: true,
      src: [{ type: "video/mp4", src: "https://cdn.example/preview.mp4" } as never],
    });

    await hoverThumbnail(true);

    const video = container.querySelector("video");
    expect(video?.getAttribute("src")).toBe("https://cdn.example/preview.mp4");
    expect(
      container.querySelector('[data-testid="frameworks-player"]'),
    ).toBeNull();

    await hoverThumbnail(false);
    expect(container.querySelector("video")).toBeNull();
  });
});

describe("VideoThumbnail one-tap prefetch", () => {
  it("requests the playback source as soon as the card is on screen", async () => {
    const onRequestPlayback = vi.fn();
    await renderThumbnail({ onRequestPlayback });

    expect(onRequestPlayback).not.toHaveBeenCalled();

    await act(async () => {
      fireIntersection(true);
    });

    expect(onRequestPlayback).toHaveBeenCalled();
  });

  it("skips visible-prefetch when the parent opts out (rate-limited endpoints)", async () => {
    const onRequestPlayback = vi.fn();
    await renderThumbnail({ onRequestPlayback, prefetchOnVisible: false });

    await act(async () => {
      fireIntersection(true);
    });

    expect(onRequestPlayback).not.toHaveBeenCalled();
  });

  it("requests the playback source on finger down, before the tap", async () => {
    const onRequestPlayback = vi.fn();
    await renderThumbnail({ onRequestPlayback });
    onRequestPlayback.mockClear();

    const card = container.firstElementChild as HTMLElement;
    await act(async () => {
      card.dispatchEvent(new Event("touchstart", { bubbles: true }));
    });

    expect(onRequestPlayback).toHaveBeenCalledTimes(1);
  });

  it("skips touchstart and click prefetch on link-navigating preview cards while keeping hover prefetch", async () => {
    const onRequestPlayback = vi.fn();
    await renderThumbnail({ enablePreview: true, onRequestPlayback });

    const card = container.firstElementChild as HTMLElement;
    await act(async () => {
      card.dispatchEvent(new Event("touchstart", { bubbles: true }));
    });
    await clickThumbnail();
    expect(onRequestPlayback).not.toHaveBeenCalled();

    await hoverThumbnail(true);
    expect(onRequestPlayback).toHaveBeenCalledTimes(1);
  });

  it("plays at once on tap when the source was already prefetched", async () => {
    await renderThumbnail({
      src: [{ type: "hls", src: "https://example.com/video.m3u8" } as never],
      playbackLoading: false,
      onRequestPlayback: () => {},
    });

    await clickThumbnail();

    expect(
      container.querySelector('[data-testid="legacy-player"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-testid="player-loading"]')).toBeNull();
  });
});
