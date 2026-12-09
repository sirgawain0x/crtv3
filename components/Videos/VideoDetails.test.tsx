// @vitest-environment jsdom
/* global globalThis */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Asset } from "livepeer/models/components";
import { PlaybackAuthorizationError } from "@/lib/hooks/livepeer/useDetailPlaybackSources";
import { livepeerViewMetricsQueryKey } from "@/lib/hooks/livepeer/useLivepeerViewMetrics";

const {
  mockUseUser,
  mockOpenAuthModal,
  mockGetAuthHeaders,
  mockGetCachedAuthHeaders,
  mockFetchFrameworksSession,
  mockGetDetailPlaybackSource,
  mockFetchVideoAssetByPlaybackId,
  mockGetThumbnailUrl,
  mockFetch,
} = vi.hoisted(() => ({
  mockUseUser: vi.fn(),
  mockOpenAuthModal: vi.fn(),
  mockGetAuthHeaders: vi.fn(),
  mockGetCachedAuthHeaders: vi.fn(),
  mockFetchFrameworksSession: vi.fn(),
  mockGetDetailPlaybackSource: vi.fn(),
  mockFetchVideoAssetByPlaybackId: vi.fn(),
  mockGetThumbnailUrl: vi.fn(),
  mockFetch: vi.fn(),
}));

vi.mock("@/lib/wallet/react", () => ({
  useUser: () => mockUseUser(),
  useAuthModal: () => ({ openAuthModal: mockOpenAuthModal }),
}));

vi.mock("@/lib/auth/useWalletAuth", () => ({
  useWalletAuth: () => ({
    getAuthHeaders: mockGetAuthHeaders,
    getCachedAuthHeaders: mockGetCachedAuthHeaders,
    isReady: true,
  }),
}));

vi.mock("@/lib/video-provider/frameworks/playback-session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/video-provider/frameworks/playback-session")>()),
  fetchFrameworksPlaybackSession: mockFetchFrameworksSession,
}));

vi.mock("@/lib/hooks/livepeer/useDetailPlaybackSources", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hooks/livepeer/useDetailPlaybackSources")>()),
  getDetailPlaybackSource: mockGetDetailPlaybackSource,
}));

vi.mock("@/components/Player/CreativeFrameworksPlayer", () => ({
  CreativeFrameworksPlayer: ({
    contentId,
    viewerJwt,
    thumbnailUrl,
    onPlay,
    onRetry,
    overlayChildren,
  }: {
    contentId: string;
    viewerJwt?: string | null;
    thumbnailUrl?: string | null;
    onPlay?: () => void;
    onRetry?: () => void;
    overlayChildren?: React.ReactNode;
  }) => (
    <div
      data-testid="discover-frameworks-player"
      data-content-id={contentId}
      data-viewer-jwt={viewerJwt ?? ""}
      data-thumbnail-url={thumbnailUrl ?? ""}
    >
      {overlayChildren}
      <button type="button" onClick={() => onPlay?.()}>
        Trigger Play
      </button>
      <button type="button" onClick={() => onRetry?.()}>
        Trigger Retry
      </button>
    </div>
  ),
}));

vi.mock("@livepeer/react/player", () => ({
  Root: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="legacy-livepeer-player">{children}</div>
  ),
  Container: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Video: () => <video />,
  LoadingIndicator: () => null,
  ErrorIndicator: () => null,
  PlayingIndicator: () => null,
  PlayPauseTrigger: () => null,
  Controls: () => null,
  LiveIndicator: () => null,
  Time: () => null,
  MuteTrigger: () => null,
  VolumeIndicator: () => null,
  Volume: () => null,
  Track: () => null,
  Range: () => null,
  Thumb: () => null,
  FullscreenIndicator: () => null,
  PictureInPictureTrigger: () => null,
  FullscreenTrigger: () => null,
  Seek: () => null,
  SeekBuffer: () => null,
  RateSelect: () => null,
  RateSelectItem: () => null,
  VideoQualitySelect: () => null,
  VideoQualitySelectItem: () => null,
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectIcon: () => null,
  SelectPortal: () => null,
  SelectContent: () => null,
  SelectViewport: () => null,
  SelectGroup: () => null,
  SelectItemText: () => null,
  SelectItemIndicator: () => null,
  MediaScopedProps: {},
  useMediaContext: () => ({ store: {} }),
  useStore: () => ({ progress: 0, fullscreen: false }),
}));

vi.mock("@livepeer/react/assets", () => ({
  PauseIcon: () => null,
  PlayIcon: () => null,
  MuteIcon: () => null,
  SettingsIcon: () => null,
  UnmuteIcon: () => null,
  LoadingIcon: () => null,
  EnterFullscreenIcon: () => null,
  ExitFullscreenIcon: () => null,
}));

vi.mock("@/lib/utils/video-assets-client", () => ({
  fetchVideoAssetByPlaybackId: mockFetchVideoAssetByPlaybackId,
}));

vi.mock("@/lib/utils/thumbnail", () => ({
  getThumbnailUrl: mockGetThumbnailUrl,
}));

vi.mock("@/lib/hooks/shoppable/useShoppableAnnotations", () => ({
  useShoppableAnnotations: () => ({ annotations: [], campaignId: null }),
}));

vi.mock("@/hooks/useIsVideoAdmin", () => ({
  useIsVideoAdmin: () => false,
}));

vi.mock("@/components/Creator/CreatorDisplay", () => ({
  CreatorDisplay: () => <div>Creator</div>,
}));

vi.mock("@/components/Player/CreativeBrandOverlay", () => ({
  CreativeBrandOverlay: () => <div data-testid="brand-overlay" />,
}));

vi.mock("@/components/Player/ShoppableOverlay", () => ({
  ShoppableOverlay: () => null,
}));

vi.mock("@/lib/utils/metoken-access", () => ({
  isMeTokenGateActive: (requires?: boolean | null) => Boolean(requires),
}));

import VideoDetails from "./VideoDetails";

const baseAsset = {
  id: "2026112504474800cb9cd959c6ce88",
  name: "Test Staging Video",
  playbackId: "Mxeb7ZTszj45ebci",
} as Asset;

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  mockUseUser.mockReturnValue(null);
  mockGetCachedAuthHeaders.mockReturnValue({ "X-Wallet-Signature": "cached-proof" });
  mockGetAuthHeaders.mockResolvedValue({ "X-Wallet-Signature": "verified-proof" });
  mockFetchVideoAssetByPlaybackId.mockResolvedValue({
    status: "published",
    thumbnail_url: "https://example.test/thumb.jpg",
  });
  mockGetThumbnailUrl.mockResolvedValue(null);
  mockFetchFrameworksSession.mockResolvedValue({
    contentId: "Mxeb7ZTszj45ebci",
    viewerJwt: "es256-viewer-jwt",
  });
  mockGetDetailPlaybackSource.mockResolvedValue([
    { type: "hls", src: "https://livepeercdn.studio/hls/abc/index.m3u8" },
  ]);
  mockFetch.mockResolvedValue(
    new Response(JSON.stringify({ success: true, playbackId: "Mxeb7ZTszj45ebci", viewCount: 1 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderVideoDetails(
  props: Partial<React.ComponentProps<typeof VideoDetails>> = {},
) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <VideoDetails
          asset={baseAsset}
          videoTitle="Test Staging Video"
          creatorAddress="0x1111111111111111111111111111111111111111"
          videoProvider="frameworks"
          requiresMeToken={false}
          {...props}
        />
      </QueryClientProvider>,
    );
  });
}

async function clickButton(label: string) {
  const btn = [...container.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label,
  );
  expect(btn).toBeDefined();
  await act(async () => {
    btn!.click();
  });
}

describe("VideoDetails native FrameWorks player migration", () => {
  it("plays public ungated FrameWorks videos immediately without requiring wallet connection and increments once on first play", async () => {
    mockUseUser.mockReturnValue(null);

    await renderVideoDetails({ requiresMeToken: false });

    expect(container.textContent).not.toContain("Connect Your Account");
    expect(mockGetCachedAuthHeaders).not.toHaveBeenCalled();
    expect(mockGetAuthHeaders).not.toHaveBeenCalled();
    expect(mockGetDetailPlaybackSource).not.toHaveBeenCalled();
    expect(mockFetchFrameworksSession).toHaveBeenCalledWith(
      "Mxeb7ZTszj45ebci",
      expect.objectContaining({
        authHeaders: undefined,
        companionAddress: undefined,
        signal: expect.any(AbortSignal),
      }),
    );

    const player = container.querySelector('[data-testid="discover-frameworks-player"]');
    expect(player).not.toBeNull();
    expect(player?.getAttribute("data-content-id")).toBe("Mxeb7ZTszj45ebci");
    expect(player?.getAttribute("data-viewer-jwt")).toBe("es256-viewer-jwt");
    expect(player?.getAttribute("data-thumbnail-url")).toBe("https://example.test/thumb.jpg");
    expect(container.querySelector('[data-testid="brand-overlay"]')).not.toBeNull();

    await clickButton("Trigger Play");
    await clickButton("Trigger Play");

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/video-assets/views/increment/Mxeb7ZTszj45ebci",
      { method: "POST" },
    );
    expect(
      queryClient.getQueryData(livepeerViewMetricsQueryKey("Mxeb7ZTszj45ebci")),
    ).toMatchObject({ viewCount: 1, totalViews: 1 });
  });

  it("gates token-gated videos cleanly when disconnected without firing playback or auth requests", async () => {
    mockUseUser.mockReturnValue(null);

    await renderVideoDetails({ requiresMeToken: true, meTokenPrice: 5 });

    expect(container.textContent).toContain("Connect Your Account");
    expect(mockFetchFrameworksSession).not.toHaveBeenCalled();
    expect(mockGetDetailPlaybackSource).not.toHaveBeenCalled();
    expect(mockGetAuthHeaders).not.toHaveBeenCalled();

    await clickButton("Get Started");
    expect(mockOpenAuthModal).toHaveBeenCalledTimes(1);
  });

  it("surfaces PlaybackAuthorizationError for connected users and lets them verify wallet access", async () => {
    mockUseUser.mockReturnValue({ address: "0x2222222222222222222222222222222222222222" });
    mockFetchFrameworksSession
      .mockRejectedValueOnce(new PlaybackAuthorizationError(403))
      .mockResolvedValueOnce({
        contentId: "Mxeb7ZTszj45ebci",
        viewerJwt: "verified-viewer-jwt",
      });

    await renderVideoDetails({ requiresMeToken: true });

    expect(container.textContent).toContain("Access verification required");
    await clickButton("Verify wallet access");

    expect(mockGetAuthHeaders).toHaveBeenCalledTimes(1);
    expect(mockFetchFrameworksSession).toHaveBeenLastCalledWith(
      "Mxeb7ZTszj45ebci",
      expect.objectContaining({
        authHeaders: { "X-Wallet-Signature": "verified-proof" },
        companionAddress: "0x2222222222222222222222222222222222222222",
      }),
    );
    const player = container.querySelector('[data-testid="discover-frameworks-player"]');
    expect(player?.getAttribute("data-viewer-jwt")).toBe("verified-viewer-jwt");
  });

  it("reloads a fresh FrameWorks session on retry and aborts stale in-flight requests", async () => {
    mockUseUser.mockReturnValue({ address: "0x2222222222222222222222222222222222222222" });
    let capturedFirstSignal: AbortSignal | undefined;
    mockFetchFrameworksSession
      .mockImplementationOnce(async (_id: string, opts?: { signal?: AbortSignal }) => {
        capturedFirstSignal = opts?.signal;
        return { contentId: "Mxeb7ZTszj45ebci", viewerJwt: "jwt-1" };
      })
      .mockResolvedValueOnce({ contentId: "Mxeb7ZTszj45ebci", viewerJwt: "jwt-2" });

    await renderVideoDetails();
    expect(capturedFirstSignal?.aborted).toBe(false);

    await clickButton("Trigger Retry");
    expect(capturedFirstSignal?.aborted).toBe(true);
    expect(mockFetchFrameworksSession).toHaveBeenCalledTimes(2);
    expect(
      container
        .querySelector('[data-testid="discover-frameworks-player"]')
        ?.getAttribute("data-viewer-jwt"),
    ).toBe("jwt-2");
  });

  it("keeps the legacy Livepeer player path when videoProvider is livepeer", async () => {
    mockUseUser.mockReturnValue(null);

    await renderVideoDetails({ videoProvider: "livepeer", requiresMeToken: false });

    expect(mockFetchFrameworksSession).not.toHaveBeenCalled();
    expect(mockGetDetailPlaybackSource).toHaveBeenCalledWith(
      "Mxeb7ZTszj45ebci",
      expect.objectContaining({ authHeaders: undefined }),
    );
    expect(container.querySelector('[data-testid="legacy-livepeer-player"]')).not.toBeNull();
  });

  it("increments view count using stored asset.playbackId when aliased to canonical contentId and updates both cache keys", async () => {
    mockUseUser.mockReturnValue(null);
    mockFetchFrameworksSession.mockResolvedValueOnce({
      contentId: "fw-canonical-123",
      viewerJwt: "es256-alias-jwt",
    });
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ success: true, playbackId: "legacy-lp-456", viewCount: 7 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    await renderVideoDetails({
      asset: {
        ...baseAsset,
        playbackId: "legacy-lp-456",
      } as Asset,
      requiresMeToken: false,
    });

    await clickButton("Trigger Play");

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/video-assets/views/increment/legacy-lp-456",
      { method: "POST" },
    );
    expect(
      queryClient.getQueryData(livepeerViewMetricsQueryKey("legacy-lp-456")),
    ).toMatchObject({ viewCount: 7, totalViews: 7 });
    expect(
      queryClient.getQueryData(livepeerViewMetricsQueryKey("fw-canonical-123")),
    ).toMatchObject({ viewCount: 7, totalViews: 7 });
  });

  it("does not restart public ungated playback when wallet hydrates, connects, or disconnects", async () => {
    mockUseUser.mockReturnValue(null);

    await renderVideoDetails({ requiresMeToken: false });
    expect(mockFetchFrameworksSession).toHaveBeenCalledTimes(1);
    expect(
      container
        .querySelector('[data-testid="discover-frameworks-player"]')
        ?.getAttribute("data-viewer-jwt"),
    ).toBe("es256-viewer-jwt");

    mockUseUser.mockReturnValue({
      address: "0x1111111111111111111111111111111111111111",
    });
    await renderVideoDetails({ requiresMeToken: false });
    expect(mockFetchFrameworksSession).toHaveBeenCalledTimes(1);
    expect(
      container
        .querySelector('[data-testid="discover-frameworks-player"]')
        ?.getAttribute("data-viewer-jwt"),
    ).toBe("es256-viewer-jwt");

    mockUseUser.mockReturnValue(null);
    await renderVideoDetails({ requiresMeToken: false });
    expect(mockFetchFrameworksSession).toHaveBeenCalledTimes(1);
  });

  it("retries non-token-gated playback returning 401 once the user connects a wallet", async () => {
    mockUseUser.mockReturnValue(null);
    mockFetchFrameworksSession
      .mockRejectedValueOnce(new PlaybackAuthorizationError(401))
      .mockResolvedValueOnce({
        contentId: "Mxeb7ZTszj45ebci",
        viewerJwt: "connected-viewer-jwt",
      });

    await renderVideoDetails({ requiresMeToken: false });
    expect(container.textContent).toContain("Connect Your Account");
    expect(mockFetchFrameworksSession).toHaveBeenCalledTimes(1);

    mockUseUser.mockReturnValue({
      address: "0x3333333333333333333333333333333333333333",
    });
    await renderVideoDetails({ requiresMeToken: false });

    expect(mockFetchFrameworksSession).toHaveBeenCalledTimes(2);
    expect(
      container
        .querySelector('[data-testid="discover-frameworks-player"]')
        ?.getAttribute("data-viewer-jwt"),
    ).toBe("connected-viewer-jwt");
  });

  it("hydrates SSR thumbnail/status with zero metadata waterfall but always fetches the session client-side", async () => {
    mockUseUser.mockReturnValue(null);

    await renderVideoDetails({
      requiresMeToken: false,
      initialThumbnailUrl: "https://cdn.example/ssr-thumb.jpg",
      initialDbStatus: "published",
    });

    // SSR thumbnail/status skip the metadata lookups ...
    expect(mockFetchVideoAssetByPlaybackId).not.toHaveBeenCalled();

    // ... but viewer JWTs are never SSR-minted: the session must come from
    // the gated client signing endpoint so bots cannot extract tokens from
    // the page response.
    expect(mockFetchFrameworksSession).toHaveBeenCalledTimes(1);

    const player = container.querySelector('[data-testid="discover-frameworks-player"]');
    expect(player).not.toBeNull();
    expect(player?.getAttribute("data-viewer-jwt")).toBe("es256-viewer-jwt");
    expect(player?.getAttribute("data-thumbnail-url")).toBe(
      "https://cdn.example/ssr-thumb.jpg",
    );

    // Explicit retry still requests a fresh client session
    mockFetchFrameworksSession.mockResolvedValueOnce({
      contentId: "Mxeb7ZTszj45ebci",
      viewerJwt: "fresh-retry-jwt",
    });
    await clickButton("Trigger Retry");
    expect(mockFetchFrameworksSession).toHaveBeenCalledTimes(2);
    expect(
      container
        .querySelector('[data-testid="discover-frameworks-player"]')
        ?.getAttribute("data-viewer-jwt"),
    ).toBe("fresh-retry-jwt");
  });
});
