// @vitest-environment jsdom
/* global globalThis */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CreateThumbnail from "./Create-thumbnail";
import { PlaybackAuthorizationError } from "@/lib/hooks/livepeer/useDetailPlaybackSources";

const { getAsset, getSources, getFrameworksSession, getCachedAuth, getAuth } = vi.hoisted(() => ({
  getAsset: vi.fn(),
  getSources: vi.fn(),
  getFrameworksSession: vi.fn(),
  getCachedAuth: vi.fn(),
  getAuth: vi.fn(),
}));
vi.mock("@/app/api/livepeer/assetUploadActions", () => ({ getLivepeerAsset: getAsset }));
vi.mock("@/lib/hooks/livepeer/useDetailPlaybackSources", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/hooks/livepeer/useDetailPlaybackSources")>(),
  getDetailPlaybackSource: getSources,
}));
vi.mock("@/lib/video-provider/frameworks/playback-session", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/video-provider/frameworks/playback-session")>(),
  fetchFrameworksPlaybackSession: getFrameworksSession,
}));
vi.mock("@/lib/auth/useWalletAuth", () => ({
  useWalletAuth: () => ({ getCachedAuthHeaders: getCachedAuth, getAuthHeaders: getAuth }),
}));
vi.mock("@/components/Player/Player", () => ({
  Player: ({ onStalled }: { onStalled: () => void }) => <button onClick={onStalled}>Simulate a stalled preview</button>,
}));
vi.mock("@/components/Player/CreativeFrameworksPlayer", () => ({
  CreativeFrameworksPlayer: ({
    contentId,
    viewerJwt,
    onStateChange,
  }: {
    contentId: string;
    viewerJwt?: string | null;
    onStateChange?: (state: string) => void;
  }) => (
    <div data-testid="stage2-frameworks-player" data-content-id={contentId} data-viewer-jwt={viewerJwt ?? ""}>
      <button onClick={() => onStateChange?.("error")}>Simulate FrameWorks error</button>
    </div>
  ),
}));
vi.mock("./CreateThumbnailForm", () => ({ default: () => <div>Thumbnail form</div> }));

const headers = { "X-Wallet-Signature": "creator-proof" };
const readyAsset = { id: "asset", playbackId: "playback", status: { phase: "ready" } };
const readyFrameworksAsset = {
  id: "20261208000000abcdef1234567890",
  playbackId: "playback",
  playbackUrl: "https://foghorn.frameworks.network/play/playback/hls/index.m3u8",
  status: { phase: "ready" },
};
const sources = [{ type: "hls", src: "https://example.test/signed.m3u8" }];
const leave = vi.fn();
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.resetAllMocks();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  getCachedAuth.mockReturnValue(headers);
  getAuth.mockResolvedValue(headers);
  getSources.mockResolvedValue(sources);
  getFrameworksSession.mockResolvedValue({ contentId: "fw-canonical", viewerJwt: "fw-jwt-token" });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

async function render() {
  await act(async () => root.render(
    <CreateThumbnail livePeerAssetId="asset" onLeave={leave} onComplete={vi.fn()} />,
  ));
}

async function click(label: string) {
  const button = [...container.querySelectorAll("button")].find(button => button.textContent === label);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

describe("upload processing and private preview", () => {
  it("recovers from a temporary polling failure and waits for a confirmed ready status", async () => {
    vi.useFakeTimers();
    getAsset.mockRejectedValueOnce(new Error("Network error"))
      .mockResolvedValueOnce({ id: "asset", status: { phase: "processing" } })
      .mockResolvedValueOnce(readyAsset);
    await render();
    expect(container.textContent).toContain("Checking again");
    expect(getSources).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("Thumbnail form");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(container.textContent).toContain("Preparing your video");
    expect(container.textContent).toContain("Last checked");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(container.textContent).toContain("Video ready");
    expect(container.textContent).toContain("Thumbnail form");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(getAsset).toHaveBeenCalledTimes(3);
  });

  it("explains a processing stall and shows the saved asset reference", async () => {
    vi.useFakeTimers();
    getAsset.mockResolvedValue({
      id: "asset",
      status: { phase: "failed", errorMessage: "Your file reached video storage, but processing stalled." },
    });
    await render();
    expect(container.textContent).toContain("Video processing failed");
    expect(container.textContent).toContain("processing stalled");
    expect(container.textContent).toContain("Video reference asset");
    expect(getSources).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(getAsset).toHaveBeenCalledOnce();
  });

  it("uses the creator proof and retries playback without restarting the upload", async () => {
    getAsset.mockResolvedValue(readyAsset);
    await render();
    expect(getSources).toHaveBeenCalledWith("playback", expect.objectContaining({ authHeaders: headers }));
    await click("Simulate a stalled preview");
    expect(container.textContent).toContain("Your video is saved, but the preview couldn’t play.");
    await click("Retry preview");
    expect(getSources).toHaveBeenCalledTimes(2);
    expect(getAsset).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Thumbnail form");
  });

  it("lets a returning creator verify an expired or missing wallet proof", async () => {
    getAsset.mockResolvedValue(readyAsset);
    getCachedAuth.mockReturnValue(null);
    getSources.mockRejectedValueOnce(new PlaybackAuthorizationError(403));
    await render();
    await click("Verify and load preview");
    expect(getAuth).toHaveBeenCalledTimes(1);
    expect(getSources).toHaveBeenLastCalledWith("playback", expect.objectContaining({ authHeaders: headers }));
  });

  it("renders CreativeFrameworksPlayer with scoped viewer session when transcoded asset is on FrameWorks", async () => {
    getAsset.mockResolvedValue(readyFrameworksAsset);
    await render();
    expect(getFrameworksSession).toHaveBeenCalledWith(
      "playback",
      expect.objectContaining({ authHeaders: headers, signal: expect.any(AbortSignal) }),
    );
    expect(getSources).not.toHaveBeenCalled();
    const player = container.querySelector("[data-testid='stage2-frameworks-player']");
    expect(player?.getAttribute("data-content-id")).toBe("fw-canonical");
    expect(player?.getAttribute("data-viewer-jwt")).toBe("fw-jwt-token");
  });

  it("prompts creator wallet verification when FrameWorks Stage 2 preview returns 403", async () => {
    getAsset.mockResolvedValue(readyFrameworksAsset);
    getCachedAuth.mockReturnValue(null);
    getFrameworksSession.mockRejectedValueOnce(new PlaybackAuthorizationError(403));
    await render();
    await click("Verify and load preview");
    expect(getAuth).toHaveBeenCalledTimes(1);
    expect(getFrameworksSession).toHaveBeenLastCalledWith(
      "playback",
      expect.objectContaining({ authHeaders: headers, signal: expect.any(AbortSignal) }),
    );
  });

  it("recovers from a FrameWorks Stage 2 player error and reloads session without restarting upload", async () => {
    getAsset.mockResolvedValue(readyFrameworksAsset);
    await render();
    await click("Simulate FrameWorks error");
    expect(container.textContent).toContain("Your video is saved, but the preview couldn’t play.");
    await click("Retry preview");
    expect(getFrameworksSession).toHaveBeenCalledTimes(2);
    expect(getAsset).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Thumbnail form");
  });
});
