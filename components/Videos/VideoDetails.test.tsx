/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Src } from '@livepeer/react';
import { PlaybackAuthorizationError } from '@/lib/hooks/livepeer/useDetailPlaybackSources';

const mocks = vi.hoisted(() => ({
  getDetailPlaybackSource: vi.fn(),
  useUser: vi.fn(),
  openAuthModal: vi.fn(),
  getAuthHeaders: vi.fn(),
  getCachedAuthHeaders: vi.fn(),
  videoProps: [] as Array<Record<string, unknown>>,
  errorIndicators: [] as Array<{ matcher: string; text: string }>,
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ setQueryData: vi.fn() }),
}));

vi.mock('@/lib/wallet/react', () => ({
  useUser: () => mocks.useUser(),
  useAuthModal: () => ({ openAuthModal: mocks.openAuthModal }),
}));

vi.mock('@/lib/types/account', () => ({
  userToAccount: (user: { address?: string } | null) =>
    user?.address ? { address: user.address } : null,
}));

vi.mock('@/lib/hooks/livepeer/useDetailPlaybackSources', async () => {
  const actual = await vi.importActual<
    typeof import('@/lib/hooks/livepeer/useDetailPlaybackSources')
  >('@/lib/hooks/livepeer/useDetailPlaybackSources');
  return {
    PlaybackAuthorizationError: actual.PlaybackAuthorizationError,
    getDetailPlaybackSource: (...args: unknown[]) => mocks.getDetailPlaybackSource(...args),
  };
});

vi.mock('@/lib/auth/useWalletAuth', () => ({
  useWalletAuth: () => ({
    getAuthHeaders: mocks.getAuthHeaders,
    getCachedAuthHeaders: mocks.getCachedAuthHeaders,
    isReady: true,
  }),
}));

vi.mock('@/hooks/useIsVideoAdmin', () => ({
  useIsVideoAdmin: () => false,
}));

vi.mock('@/lib/hooks/shoppable/useShoppableAnnotations', () => ({
  useShoppableAnnotations: () => ({ annotations: [], campaignId: null }),
}));

vi.mock('@/lib/utils/video-assets-client', () => ({
  fetchVideoAssetByPlaybackId: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/utils/thumbnail', () => ({
  getThumbnailUrl: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/utils/image-gateway', () => ({
  convertFailingGateway: (url: string) => url,
}));

vi.mock('@/lib/access-key', () => ({
  generateAccessKey: () => 'access-key',
}));

vi.mock('@/components/Creator/CreatorDisplay', () => ({
  CreatorDisplay: () => null,
}));

vi.mock('@/components/Player/CreativeBrandOverlay', () => ({
  CreativeBrandOverlay: () => null,
}));

vi.mock('@/components/Player/ShoppableOverlay', () => ({
  ShoppableOverlay: () => null,
}));

vi.mock('@/components/Videos/LicensePurchaseDialog', () => ({
  LicensePurchaseDialog: () => null,
}));

vi.mock('@/components/Player/Subtitles', () => ({
  SubtitlesDisplay: () => null,
  SubtitlesControl: () => null,
  SubtitlesProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SubtitlesLanguageSelect: () => null,
  useSubtitles: () => ({ subtitles: null }),
}));

vi.mock('@livepeer/react/assets', () => {
  const Icon = () => null;
  return {
    PauseIcon: Icon,
    PlayIcon: Icon,
    MuteIcon: Icon,
    SettingsIcon: Icon,
    UnmuteIcon: Icon,
    LoadingIcon: () => <span data-testid="loading-icon" />,
    EnterFullscreenIcon: Icon,
    ExitFullscreenIcon: Icon,
  };
});

vi.mock('@livepeer/react/player', () => {
  const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  const Container = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
    ({ children, ...rest }, ref) => (
      <div ref={ref} data-testid="player-container" {...rest}>
        {children}
      </div>
    ),
  );
  Container.displayName = 'Container';

  const Video = ({
    hlsConfig,
    onPlay,
    onWaiting,
    onCanPlay,
    onLoadedData,
    onPlaying,
    onTimeUpdate,
    title,
    className,
    poster,
  }: Record<string, any>) => {
    mocks.videoProps.push({ hlsConfig, title, poster });
    return (
      <video
        data-testid="mock-video"
        className={className}
        poster={poster}
        onPlay={onPlay}
        onWaiting={onWaiting}
        onCanPlay={onCanPlay}
        onLoadedData={onLoadedData}
        onPlaying={onPlaying}
        onTimeUpdate={onTimeUpdate}
      />
    );
  };

  return {
    Root: ({ children }: { children?: React.ReactNode }) => (
      <div data-testid="player-root">{children}</div>
    ),
    Container,
    Video,
    LoadingIndicator: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
    ErrorIndicator: ({ matcher, children }: { matcher: string; children?: React.ReactNode }) => (
      <div data-testid={`error-indicator-${matcher}`}>{children}</div>
    ),
    PlayingIndicator: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
    PlayPauseTrigger: ({
      children,
      onClick,
      className,
    }: {
      children?: React.ReactNode;
      onClick?: React.MouseEventHandler<HTMLButtonElement>;
      className?: string;
    }) => (
      <button type="button" data-testid="play-pause-trigger" className={className} onClick={onClick}>
        {children}
      </button>
    ),
    Controls: Box,
    LiveIndicator: Box,
    Time: () => null,
    MuteTrigger: ({ children }: { children?: React.ReactNode }) => <button type="button">{children}</button>,
    VolumeIndicator: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
    Volume: Box,
    Track: Box,
    Range: Box,
    Thumb: Box,
    FullscreenIndicator: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
    FullscreenTrigger: Box,
    PictureInPictureTrigger: Box,
    Seek: Box,
    SeekBuffer: Box,
    RateSelect: Box,
    SelectTrigger: Box,
    SelectValue: () => null,
    SelectIcon: Box,
    SelectPortal: Box,
    SelectContent: Box,
    SelectViewport: Box,
    SelectGroup: Box,
    RateSelectItem: Box,
    SelectItemText: Box,
    SelectItemIndicator: Box,
    VideoQualitySelect: Box,
    VideoQualitySelectItem: Box,
  };
});

import VideoDetails from './VideoDetails';

const FRAMEWORKS_SRC: Src[] = [
  {
    src: 'https://edge-us-1.media-us-1.frameworks.network/hls/vod/index.m3u8?tkn=provider-session&fwjwt=viewer-jwt',
    type: 'hls',
    mime: 'application/vnd.apple.mpegurl',
    width: null,
    height: null,
  } as Src,
];

const LIVEPEER_SRC: Src[] = [
  {
    src: 'https://livepeercdn.studio/hls/abc123/index.m3u8',
    type: 'hls',
    mime: 'application/vnd.apple.mpegurl',
    width: null,
    height: null,
  } as Src,
];

const ASSET = {
  id: 'asset-1',
  name: 'Test VOD',
  playbackId: 'pb-123',
} as any;

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.videoProps.length = 0;
  mocks.getDetailPlaybackSource.mockReset();
  mocks.useUser.mockReset().mockReturnValue({ address: '0x1234567890abcdef1234567890abcdef12345678' });
  mocks.getCachedAuthHeaders.mockReset().mockReturnValue(null);
  mocks.getAuthHeaders.mockReset().mockResolvedValue({ 'X-Wallet-Signature': 'sig' });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderDetails(asset = ASSET) {
  await act(async () => {
    root.render(<VideoDetails asset={asset} videoTitle="Test VOD" />);
  });
}

describe('VideoDetails playback lifecycle', () => {
  it('does not fetch playback sources while disconnected and fetches once connected', async () => {
    mocks.useUser.mockReturnValue(null);
    mocks.getDetailPlaybackSource.mockResolvedValue(FRAMEWORKS_SRC);

    await renderDetails();
    expect(mocks.getDetailPlaybackSource).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Connect Your Account');

    mocks.useUser.mockReturnValue({ address: '0x1234567890abcdef1234567890abcdef12345678' });
    await renderDetails();
    expect(mocks.getDetailPlaybackSource).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="player-root"]')).not.toBeNull();
  });

  it('does not fire the 45s watchdog during delayed manual playback when play was never requested', async () => {
    vi.useFakeTimers();
    mocks.getDetailPlaybackSource.mockResolvedValue(FRAMEWORKS_SRC);

    await renderDetails();
    expect(container.querySelector('[data-testid="player-root"]')).not.toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(container.querySelector('[data-testid="player-root"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Video playback did not start');
  });

  it('fires the 45s watchdog after playback is requested if media never becomes ready, and skips when ready', async () => {
    vi.useFakeTimers();
    mocks.getDetailPlaybackSource.mockResolvedValue(FRAMEWORKS_SRC);

    await renderDetails();

    // Request playback via Play button; video stays at readyState 0.
    const trigger = container.querySelector('[data-testid="play-pause-trigger"]') as HTMLButtonElement;
    await act(async () => {
      trigger.click();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000);
    });

    expect(container.textContent).toContain('Video playback did not start');
    expect(container.textContent).toContain('Retry playback');

    // Retry and mark ready via loadeddata before 45s elapses.
    const retryBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Retry playback'),
    )!;
    await act(async () => {
      retryBtn.click();
    });

    const video = container.querySelector('[data-testid="mock-video"]') as HTMLVideoElement;
    await act(async () => {
      video.dispatchEvent(new Event('play', { bubbles: true }));
      video.dispatchEvent(new Event('loadeddata', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(container.querySelector('[data-testid="player-root"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Video playback did not start');
  });

  it('surfaces PlaybackAuthorizationError distinctly and retries with wallet verification', async () => {
    mocks.getDetailPlaybackSource
      .mockRejectedValueOnce(new PlaybackAuthorizationError(403))
      .mockResolvedValueOnce(FRAMEWORKS_SRC);

    await renderDetails();

    expect(container.textContent).toContain('Access verification required');
    expect(container.textContent).toContain('Verify your wallet access to continue');

    const verifyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Verify wallet access'),
    )!;
    await act(async () => {
      verifyBtn.click();
    });

    expect(mocks.getAuthHeaders).toHaveBeenCalledTimes(1);
    expect(mocks.getDetailPlaybackSource).toHaveBeenCalledTimes(2);
    expect(mocks.getDetailPlaybackSource.mock.calls[1][1]).toMatchObject({
      authHeaders: { 'X-Wallet-Signature': 'sig' },
    });
    expect(container.querySelector('[data-testid="player-root"]')).not.toBeNull();
  });

  it('aborts superseded playback requests and aborts in-flight requests on unmount', async () => {
    const signals: AbortSignal[] = [];
    let resolveFirst!: (val: Src[]) => void;

    mocks.getDetailPlaybackSource
      .mockImplementationOnce((_id: string, opts: { signal: AbortSignal }) => {
        signals.push(opts.signal);
        return new Promise<Src[]>((resolve) => {
          resolveFirst = resolve;
        });
      })
      .mockImplementationOnce((_id: string, opts: { signal: AbortSignal }) => {
        signals.push(opts.signal);
        return new Promise<Src[]>(() => {});
      });

    await renderDetails();
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);

    // Rerender with a new playbackId to trigger a superseding request.
    await renderDetails({ id: 'asset-2', name: 'Test VOD 2', playbackId: 'pb-456' } as any);
    expect(signals).toHaveLength(2);
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);

    // Resolving the aborted first request must not mount the player.
    await act(async () => {
      resolveFirst(FRAMEWORKS_SRC);
    });
    expect(container.querySelector('[data-testid="player-root"]')).toBeNull();

    // Unmounting aborts the active second request.
    await act(async () => root.unmount());
    expect(signals[1].aborted).toBe(true);
  });

  it('passes FrameWorks hlsConfig for FrameWorks sources, leaves Livepeer hlsConfig undefined, and shows actionable ErrorIndicators without spinners', async () => {
    mocks.getDetailPlaybackSource.mockResolvedValueOnce(FRAMEWORKS_SRC);
    await renderDetails();

    const fwVideoProps = mocks.videoProps.at(-1);
    expect(fwVideoProps?.hlsConfig).toBeDefined();
    expect(typeof (fwVideoProps?.hlsConfig as { xhrSetup?: unknown }).xhrSetup).toBe('function');

    // ErrorIndicators must not render loading spinners and must show actionable buttons.
    for (const matcher of ['all', 'offline', 'access-control']) {
      const indicator = container.querySelector(`[data-testid="error-indicator-${matcher}"]`)!;
      expect(indicator).not.toBeNull();
      expect(indicator.querySelector('[data-testid="loading-icon"]')).toBeNull();
      expect(indicator.querySelector('button')).not.toBeNull();
    }

    mocks.getDetailPlaybackSource.mockResolvedValueOnce(LIVEPEER_SRC);
    await renderDetails({ id: 'asset-lp', name: 'Livepeer VOD', playbackId: 'pb-lp' } as any);
    const lpVideoProps = mocks.videoProps.at(-1);
    expect(lpVideoProps?.hlsConfig).toBeUndefined();
  });
});
