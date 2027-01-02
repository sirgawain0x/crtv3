/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  renderedProps: [] as Array<Record<string, unknown>>,
  retryFn: vi.fn(),
  reloadFn: vi.fn(),
  playFn: vi.fn(),
  getErrorFn: vi.fn<() => string | null>(() => null),
  setMutedFn: vi.fn(),
  omitVideo: false,
  omitReload: false,
  latestOnStateChange: null as ((state: string, ctx?: Record<string, unknown>) => void) | null,
}));

vi.mock('@livepeer-frameworks/player-react/player.css', () => ({}));

vi.mock('@livepeer-frameworks/player-react', () => {
  const Player = React.forwardRef<any, any>(
    ({ contentId, contentType, thumbnailUrl, options, endpoints, onStateChange }, ref) => {
      mocks.renderedProps.push({ contentId, contentType, thumbnailUrl, options, endpoints });
      mocks.latestOnStateChange = onStateChange ?? null;
      const videoRef = React.useRef<HTMLVideoElement | null>(null);

      React.useImperativeHandle(ref, () => ({
        retry: mocks.retryFn,
        ...(mocks.omitReload ? {} : { reload: mocks.reloadFn }),
        play: mocks.playFn,
        getError: mocks.getErrorFn,
        setMuted: mocks.setMutedFn,
        getVideoElement: () => (mocks.omitVideo ? null : videoRef.current),
      }));

      return (
        <div data-testid="mock-fw-sdk-player">
          {!mocks.omitVideo ? <video ref={videoRef} data-testid="mock-fw-video" /> : null}
        </div>
      );
    },
  );
  Player.displayName = 'MockFrameworksPlayer';
  return { Player, PlayerManager: class {} };
});

import { CreativeFrameworksPlayer, shouldRetryFrameworksHls } from './CreativeFrameworksPlayer';

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.renderedProps.length = 0;
  mocks.retryFn.mockReset();
  mocks.reloadFn.mockReset();
  mocks.playFn.mockReset();
  mocks.getErrorFn.mockReset();
  mocks.getErrorFn.mockReturnValue(null);
  mocks.setMutedFn.mockReset();
  mocks.omitVideo = false;
  mocks.omitReload = false;
  mocks.latestOnStateChange = null;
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

describe('shouldRetryFrameworksHls', () => {
  const retryConfig = { maxNumRetry: 3 };

  it('retries status 0 and missing-status transport errors up to the retry budget, then stops', () => {
    expect(shouldRetryFrameworksHls(retryConfig, 0, false, { code: 0 })).toBe(true);
    expect(shouldRetryFrameworksHls(retryConfig, 2, false, { code: 0 })).toBe(true);
    expect(shouldRetryFrameworksHls(retryConfig, 3, false, { code: 0 })).toBe(false);

    expect(shouldRetryFrameworksHls(retryConfig, 0, false, undefined)).toBe(true);
    expect(shouldRetryFrameworksHls(retryConfig, 2, false, {})).toBe(true);
    expect(shouldRetryFrameworksHls(retryConfig, 3, false, {})).toBe(false);
  });
});

describe('CreativeFrameworksPlayer POC wrapper', () => {
  it('passes scoped playbackAuth token without tenant authToken and forwards video lifecycle events', async () => {
    vi.stubGlobal('MediaSource', function MediaSource() {});
    const onPlay = vi.fn();
    const onTimeUpdate = vi.fn();

    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          contentType="vod"
          viewerJwt="es256.viewer.jwt"
          thumbnailUrl="https://cdn.example/poster.jpg"
          onPlay={onPlay}
          onTimeUpdate={onTimeUpdate}
        />,
      );
    });

    const props = mocks.renderedProps.at(-1)!;
    expect(props.contentId).toBe('soORC6JjEknpRMw1');
    expect(props.contentType).toBe('vod');
    expect(props.thumbnailUrl).toBe('https://cdn.example/poster.jpg');
    expect(props.options).toMatchObject({
      autoplay: false,
      muted: false,
      playbackMode: 'quality',
      forcePlayer: 'hlsjs',
      playbackAuth: {
        token: 'es256.viewer.jwt',
        transport: 'query',
      },
    });
    expect((props.options as Record<string, unknown>).authToken).toBeUndefined();

    const video = container.querySelector('[data-testid="mock-fw-video"]') as HTMLVideoElement;
    Object.defineProperty(video, 'currentTime', { value: 12.5, configurable: true });

    await act(async () => {
      video.dispatchEvent(new Event('play'));
      video.dispatchEvent(new Event('timeupdate'));
    });

    expect(onPlay).toHaveBeenCalledTimes(1);
    expect(onTimeUpdate).toHaveBeenCalledWith(12.5, video);
  });

  it('auto-retries gateway_error once in-place via reload(), then shows an actionable alert', async () => {
    const onRetry = vi.fn();

    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="es256.viewer.jwt"
          onRetry={onRetry}
        />,
      );
    });

    // First failure: silent in-place controller reload, never parent onRetry.
    await act(async () => {
      mocks.latestOnStateChange?.('gateway_error', { error: 'Gateway unavailable' });
    });

    expect(mocks.reloadFn).toHaveBeenCalledTimes(1);
    expect(mocks.retryFn).not.toHaveBeenCalled();
    expect(onRetry).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      'Weak connection — retrying…',
    );

    // Second failure: the fatal alert appears with a manual retry wired to parent onRetry.
    await act(async () => {
      mocks.latestOnStateChange?.('gateway_error', { error: 'Gateway unavailable' });
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain('Unable to play this video');
    expect(alert?.textContent).toContain('Gateway unavailable');

    const retryBtn = alert?.querySelector('button') as HTMLButtonElement;
    await act(async () => {
      retryBtn.click();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('falls back to controller.retry() on gateway_error when reload() is absent', async () => {
    mocks.omitReload = true;
    const onRetry = vi.fn();

    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="es256.viewer.jwt"
          onRetry={onRetry}
        />,
      );
    });

    await act(async () => {
      mocks.latestOnStateChange?.('gateway_error', { error: 'Gateway unavailable' });
    });

    expect(mocks.reloadFn).not.toHaveBeenCalled();
    expect(mocks.retryFn).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('translates a weak-signal startup failure into plain words', async () => {
    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="es256.viewer.jwt"
        />,
      );
    });

    await act(async () => {
      mocks.latestOnStateChange?.('error', {
        error: 'HLS fatal startup timed out before media became playable',
      });
    });
    // First failure auto-retries through the controller.
    expect(mocks.retryFn).toHaveBeenCalledTimes(1);

    await act(async () => {
      mocks.latestOnStateChange?.('error', {
        error: 'HLS fatal startup timed out before media became playable',
      });
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('too slow');
    expect(alert?.textContent).toContain('Retry');
    expect(alert?.textContent).not.toContain('HLS fatal');
  });

  it('leaves options.hlsConfig undefined because weak-signal config is injected at PlayerManager level', async () => {
    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="es256.viewer.jwt"
        />,
      );
    });

    const props = mocks.renderedProps.at(-1)!;
    expect((props.options as Record<string, unknown>).hlsConfig).toBeUndefined();
  });

  it('reads controller.getError() when player-react omits context on error states', async () => {
    mocks.getErrorFn.mockReturnValue('HLS fatal startup timed out before media became playable');

    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="es256.viewer.jwt"
        />,
      );
    });

    await act(async () => {
      mocks.latestOnStateChange?.('error');
    });
    expect(mocks.retryFn).toHaveBeenCalledTimes(1);

    await act(async () => {
      mocks.latestOnStateChange?.('error');
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('too slow');
    expect(alert?.textContent).toContain('Retry');
  });

  it('shows non-weak-signal controller.getError() text immediately when non-retryable and generic fallback when null', async () => {
    mocks.getErrorFn.mockReturnValue('Stream not found');

    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="es256.viewer.jwt"
        />,
      );
    });

    await act(async () => {
      mocks.latestOnStateChange?.('error');
    });
    expect(mocks.retryFn).not.toHaveBeenCalled();
    expect(mocks.reloadFn).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Stream not found');

    mocks.getErrorFn.mockReturnValue(null);
    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="other-id"
          viewerJwt="es256.viewer.jwt"
        />,
      );
    });
    await act(async () => {
      mocks.latestOnStateChange?.('error');
    });
    expect(mocks.retryFn).toHaveBeenCalledTimes(1);
    await act(async () => {
      mocks.latestOnStateChange?.('error');
    });
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('The stream could not be loaded. Please try again.');
    expect(alert?.textContent).not.toContain('too slow');
  });

  it('renders a center play button when paused/idle, calls controller.play(), and hides once playback starts', async () => {
    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="es256.viewer.jwt"
        />,
      );
    });

    const playBtn = container.querySelector('button[aria-label="Play video"]') as HTMLButtonElement;
    expect(playBtn).not.toBeNull();

    // Even if clicked before ready state, attached video allows immediate play() attempt
    await act(async () => {
      playBtn.click();
    });
    expect(mocks.playFn).toHaveBeenCalledTimes(1);

    const video = container.querySelector('[data-testid="mock-fw-video"]') as HTMLVideoElement;
    await act(async () => {
      video.dispatchEvent(new Event('play'));
    });

    expect(container.querySelector('button[aria-label="Play video"]')).toBeNull();

    await act(async () => {
      video.dispatchEvent(new Event('ended'));
    });
    expect(container.querySelector('button[aria-label="Replay video"]')).not.toBeNull();
  });

  it('queues play intent clicked while booting and triggers play() once player reaches paused state', async () => {
    mocks.omitVideo = true;

    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="es256.viewer.jwt"
        />,
      );
    });

    const playBtn = container.querySelector('button[aria-label="Play video"]') as HTMLButtonElement;
    await act(async () => {
      playBtn.click();
    });
    expect(mocks.playFn).not.toHaveBeenCalled();

    await act(async () => {
      mocks.latestOnStateChange?.('paused');
    });
    expect(mocks.playFn).toHaveBeenCalledTimes(1);
  });

  it('stops the spinner and allows retry when play() rejects instead of spinning forever', async () => {
    mocks.playFn.mockRejectedValueOnce(new Error('play() failed: NotAllowedError'));

    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="es256.viewer.jwt"
        />,
      );
    });

    const playBtn = container.querySelector('button[aria-label="Play video"]') as HTMLButtonElement;
    await act(async () => {
      playBtn.click();
    });
    expect(mocks.playFn).toHaveBeenCalledTimes(1);

    // Flush the rejection handler: spinner must clear, Play button stays clickable.
    await act(async () => {});
    const stillThere = container.querySelector('button[aria-label="Play video"]') as HTMLButtonElement;
    expect(stillThere).not.toBeNull();
    expect(stillThere.querySelector('.animate-spin')).toBeNull();

    // Clicking again dispatches a fresh play() attempt.
    mocks.playFn.mockResolvedValueOnce(undefined);
    await act(async () => {
      stillThere.click();
    });
    expect(mocks.playFn).toHaveBeenCalledTimes(2);
  });

  it('keeps the Replay button visible until playback actually restarts', async () => {
    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="es256.viewer.jwt"
        />,
      );
    });

    const video = container.querySelector('[data-testid="mock-fw-video"]') as HTMLVideoElement;
    await act(async () => {
      video.dispatchEvent(new Event('play'));
    });
    expect(container.querySelector('button[aria-label="Play video"]')).toBeNull();

    await act(async () => {
      video.dispatchEvent(new Event('ended'));
    });
    const replayBtn = container.querySelector('button[aria-label="Replay video"]') as HTMLButtonElement;
    expect(replayBtn).not.toBeNull();

    // Clicking Replay must not unmount the button before playback resumes.
    await act(async () => {
      replayBtn.click();
    });
    const replayWhileRestarting = container.querySelector(
      'button[aria-label="Replay video"]',
    ) as HTMLButtonElement;
    expect(replayWhileRestarting).not.toBeNull();
    expect(replayWhileRestarting.querySelector('.animate-spin')).not.toBeNull();

    await act(async () => {
      video.dispatchEvent(new Event('play'));
    });
    expect(container.querySelector('button[aria-label="Replay video"]')).toBeNull();
  });

  it('resets poster loading on thumbnail change without getting stuck on the skeleton', async () => {
    const renderPlayer = (thumbnailUrl: string) =>
      act(async () => {
        root.render(
          <CreativeFrameworksPlayer
            contentId="soORC6JjEknpRMw1"
            viewerJwt="es256.viewer.jwt"
            thumbnailUrl={thumbnailUrl}
          />,
        );
      });

    await renderPlayer('https://cdn.example/poster-a.jpg');

    const overlay = () =>
      container.querySelector('div[aria-hidden="true"].z-10') as HTMLElement;
    expect(overlay()).not.toBeNull();
    expect(overlay().querySelector('.animate-pulse')).not.toBeNull();

    // Cached image loads immediately.
    await act(async () => {
      overlay().querySelector('img')!.dispatchEvent(new Event('load'));
    });
    expect(overlay().querySelector('.animate-pulse')).toBeNull();
    expect(overlay().querySelector('img')?.className).toContain('opacity-100');

    // New thumbnail URL resets to loading (skeleton), then loads cleanly —
    // never stuck, even if load fires before passive effects.
    await renderPlayer('https://cdn.example/poster-b.jpg');
    expect(overlay()).not.toBeNull();
    expect(overlay().querySelector('.animate-pulse')).not.toBeNull();
    expect(overlay().querySelector('img')?.className).toContain('opacity-0');

    await act(async () => {
      overlay().querySelector('img')!.dispatchEvent(new Event('load'));
    });
    expect(overlay().querySelector('.animate-pulse')).toBeNull();
    expect(overlay().querySelector('img')?.className).toContain('opacity-100');
  });

  it('removes the poster overlay when the thumbnail fails to load', async () => {
    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="es256.viewer.jwt"
          thumbnailUrl="https://cdn.example/broken.jpg"
        />,
      );
    });

    const overlay = () =>
      container.querySelector('div[aria-hidden="true"].z-10');
    expect(overlay()).not.toBeNull();

    await act(async () => {
      overlay()!.querySelector('img')!.dispatchEvent(new Event('error'));
    });

    // No broken-image icon or black box left covering the player.
    expect(container.querySelector('div[aria-hidden="true"].z-10')).toBeNull();
    expect(container.querySelector('[data-testid="mock-fw-sdk-player"]')).not.toBeNull();
  });

  it('starts muted playback immediately when playOnMount is set and offers Tap to unmute', async () => {
    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="es256.viewer.jwt"
          playOnMount
        />,
      );
    });

    const props = mocks.renderedProps.at(-1)!;
    expect((props.options as Record<string, unknown>).muted).toBe(true);
    expect(mocks.playFn).toHaveBeenCalledTimes(1);

    const playBtn = container.querySelector('button[aria-label="Play video"]');
    expect(playBtn?.querySelector('.animate-spin')).not.toBeNull();

    const video = container.querySelector('[data-testid="mock-fw-video"]') as HTMLVideoElement;
    video.muted = true;
    await act(async () => {
      video.dispatchEvent(new Event('play'));
    });

    const unmuteBtn = container.querySelector('button[aria-label="Tap to unmute"]') as HTMLButtonElement;
    expect(unmuteBtn).not.toBeNull();

    let clickEvent!: MouseEvent;
    await act(async () => {
      clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
      unmuteBtn.dispatchEvent(clickEvent);
    });
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(video.muted).toBe(false);
    expect(mocks.setMutedFn).toHaveBeenCalledWith(false);
    expect(container.querySelector('button[aria-label="Tap to unmute"]')).toBeNull();
  });

  it('shows a buffering spinner after waiting for 400ms and hides it when playing resumes', async () => {
    vi.useFakeTimers();

    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="es256.viewer.jwt"
        />,
      );
    });

    const video = container.querySelector('[data-testid="mock-fw-video"]') as HTMLVideoElement;
    await act(async () => {
      video.dispatchEvent(new Event('play'));
    });
    expect(container.querySelector('[role="status"][aria-label="Loading video"]')).toBeNull();

    await act(async () => {
      video.dispatchEvent(new Event('waiting'));
    });
    // Debounced so brief stalls do not flash a spinner.
    expect(container.querySelector('[role="status"][aria-label="Loading video"]')).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(container.querySelector('[role="status"][aria-label="Loading video"]')).not.toBeNull();

    await act(async () => {
      video.dispatchEvent(new Event('playing'));
    });
    expect(container.querySelector('[role="status"][aria-label="Loading video"]')).toBeNull();
  });

  it('unmutes the video element on center Play click when muted is false', async () => {
    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="es256.viewer.jwt"
        />,
      );
    });

    const video = container.querySelector('[data-testid="mock-fw-video"]') as HTMLVideoElement;
    video.muted = true;
    video.volume = 0;

    const playBtn = container.querySelector('button[aria-label="Play video"]') as HTMLButtonElement;
    await act(async () => {
      playBtn.click();
    });

    expect(video.muted).toBe(false);
    expect(video.volume).toBeGreaterThan(0);
    expect(mocks.setMutedFn).toHaveBeenCalledWith(false);
    expect(mocks.playFn).toHaveBeenCalledTimes(1);
  });

  it('skips auto-retry and immediately displays deterministic gateway errors such as unverified tenant / non-public stream', async () => {
    const onRetry = vi.fn();

    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="es256.viewer.jwt"
          onRetry={onRetry}
        />,
      );
    });

    await act(async () => {
      mocks.latestOnStateChange?.('gateway_error', {
        error: "This stream isn't public yet",
      });
    });

    expect(mocks.reloadFn).not.toHaveBeenCalled();
    expect(mocks.retryFn).not.toHaveBeenCalled();
    expect(onRetry).not.toHaveBeenCalled();

    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain('Unable to play this video');
    expect(alert?.textContent).toContain("This stream isn't public yet");

    const retryBtn = alert?.querySelector('button') as HTMLButtonElement;
    await act(async () => {
      retryBtn.click();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('does not re-arm auto-retry when viewerJwt changes for the same contentId', async () => {
    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="jwt-1"
        />,
      );
    });

    await act(async () => {
      mocks.latestOnStateChange?.('error', { error: 'Gateway unavailable' });
    });
    expect(mocks.retryFn).toHaveBeenCalledTimes(1);

    await act(async () => {
      mocks.latestOnStateChange?.('error', { error: 'Gateway unavailable' });
    });
    expect(container.querySelector('[role="alert"]')).not.toBeNull();

    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="jwt-2"
        />,
      );
    });

    await act(async () => {
      mocks.latestOnStateChange?.('error', { error: 'Gateway unavailable' });
    });
    expect(mocks.retryFn).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('falls back to muted playback when queued play rejects with NotAllowedError after cold boot', async () => {
    mocks.omitVideo = true;
    mocks.playFn
      .mockRejectedValueOnce(new DOMException('Autoplay blocked', 'NotAllowedError'))
      .mockResolvedValueOnce(undefined);

    await act(async () => {
      root.render(
        <CreativeFrameworksPlayer
          contentId="soORC6JjEknpRMw1"
          viewerJwt="es256.viewer.jwt"
        />,
      );
    });

    const playBtn = container.querySelector('button[aria-label="Play video"]') as HTMLButtonElement;
    await act(async () => {
      playBtn.click();
    });
    expect(mocks.playFn).not.toHaveBeenCalled();

    // Now player reaches paused state and runs the queued play attempt asynchronously.
    mocks.omitVideo = false;
    await act(async () => {
      mocks.latestOnStateChange?.('paused');
    });
    // Flush the NotAllowedError rejection and muted retry promise.
    await act(async () => {});

    expect(mocks.setMutedFn).toHaveBeenCalledWith(true);
    expect(mocks.playFn).toHaveBeenCalledTimes(2);
  });
});
