/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hlsInstances: Array<{
  handlers: Record<string, (...args: unknown[]) => void>;
  loadSource: ReturnType<typeof vi.fn>;
  attachMedia: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  recoverMediaError: ReturnType<typeof vi.fn>;
}> = [];

const isSupportedMock = vi.fn(() => true);

vi.mock("hls.js", () => {
  class MockHls {
    static isSupported = () => isSupportedMock();
    static Events = {
      MANIFEST_PARSED: "hlsManifestParsed",
      ERROR: "hlsError",
    };
    static ErrorTypes = {
      NETWORK_ERROR: "networkError",
      MEDIA_ERROR: "mediaError",
    };
    handlers: Record<string, (...args: unknown[]) => void> = {};
    loadSource = vi.fn();
    attachMedia = vi.fn();
    destroy = vi.fn();
    recoverMediaError = vi.fn();
    constructor() {
      hlsInstances.push(this);
    }
    on(event: string, cb: (...args: unknown[]) => void) {
      this.handlers[event] = cb;
    }
  }
  return { default: MockHls };
});

import { CreativeHlsPlayer } from "./CreativeHlsPlayer";

describe("CreativeHlsPlayer", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    hlsInstances.length = 0;
    isSupportedMock.mockReturnValue(true);
    Object.defineProperty(HTMLMediaElement.prototype, "play", {
      configurable: true,
      value: vi.fn().mockResolvedValue(undefined),
    });
    Object.defineProperty(HTMLMediaElement.prototype, "pause", {
      configurable: true,
      value: vi.fn(),
    });
    Object.defineProperty(HTMLMediaElement.prototype, "load", {
      configurable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("loads HLS source via hls.js and starts playback on Play click", async () => {
    await act(async () => {
      root.render(
        <CreativeHlsPlayer
          hlsUrl="https://vz-demo.b-cdn.net/vid-1/playlist.m3u8"
          thumbnailUrl="https://api.grove.storage/thumb.jpg"
          title="Test Video"
        />,
      );
    });

    expect(hlsInstances).toHaveLength(1);
    expect(hlsInstances[0].loadSource).toHaveBeenCalledWith(
      "https://vz-demo.b-cdn.net/vid-1/playlist.m3u8",
    );
    expect(hlsInstances[0].attachMedia).toHaveBeenCalledTimes(1);

    const playBtn = container.querySelector('button[aria-label="Play video"]') as HTMLButtonElement;
    expect(playBtn).not.toBeNull();
    await act(async () => {
      playBtn.click();
    });
    const video = container.querySelector("video");
    expect(video?.play).toHaveBeenCalled();
  });

  it("falls back to native HLS when hls.js is unsupported (Safari/iOS)", async () => {
    isSupportedMock.mockReturnValue(false);
    Object.defineProperty(HTMLMediaElement.prototype, "canPlayType", {
      configurable: true,
      value: vi.fn(() => "probably"),
    });

    await act(async () => {
      root.render(
        <CreativeHlsPlayer
          hlsUrl="https://vz-demo.b-cdn.net/vid-2/playlist.m3u8"
          title="Safari Video"
        />,
      );
    });

    expect(hlsInstances).toHaveLength(0);
    expect(container.querySelector("video")?.getAttribute("src")).toBe(
      "https://vz-demo.b-cdn.net/vid-2/playlist.m3u8",
    );
  });

  it("shows error overlay and invokes onRetry on fatal HLS network error", async () => {
    const onRetry = vi.fn();
    await act(async () => {
      root.render(
        <CreativeHlsPlayer
          hlsUrl="https://vz-demo.b-cdn.net/vid-3/playlist.m3u8"
          onRetry={onRetry}
        />,
      );
    });

    act(() => {
      hlsInstances[0].handlers.hlsError("hlsError", {
        fatal: true,
        type: "networkError",
      });
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Unable to play this video");
    const retryBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.includes("Retry playback"),
    ) as HTMLButtonElement;
    act(() => {
      retryBtn.click();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows Tap to unmute button when playing muted", async () => {
    await act(async () => {
      root.render(
        <CreativeHlsPlayer
          hlsUrl="https://vz-demo.b-cdn.net/vid-4/playlist.m3u8"
          autoplay
          muted
        />,
      );
    });

    const video = container.querySelector("video")!;
    act(() => {
      video.dispatchEvent(new Event("play"));
    });
    const unmuteBtn = container.querySelector('button[aria-label="Tap to unmute"]') as HTMLButtonElement;
    expect(unmuteBtn).not.toBeNull();
    act(() => {
      unmuteBtn.click();
    });
    expect(video.muted).toBe(false);
  });
});
