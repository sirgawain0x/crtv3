/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rootProps: [] as Array<Record<string, unknown>>,
  videoProps: [] as Array<Record<string, unknown>>,
  volumeIndicatorMatchers: [] as unknown[],
  playFn: vi.fn(async () => undefined),
}));

vi.mock('@livepeer/react/player', () => {
  const stub = (name: string) =>
    React.forwardRef<any, any>(({ children, ...props }, ref) => {
      if (name === 'Root') mocks.rootProps.push(props);
      if (name === 'Video') {
        mocks.videoProps.push(props);
        return React.createElement('video', { ...props, ref, children: null });
      }
      if (name === 'VolumeIndicator') {
        mocks.volumeIndicatorMatchers.push(props.matcher);
      }
      return React.createElement(
        'div',
        { ...props, ref, [`data-livepeer-${name.toLowerCase()}`]: true },
        children,
      );
    });
  return {
    Root: stub('Root'),
    Container: stub('Container'),
    Video: stub('Video'),
    LoadingIndicator: stub('LoadingIndicator'),
    ErrorIndicator: stub('ErrorIndicator'),
    PlayPauseTrigger: stub('PlayPauseTrigger'),
    PlayingIndicator: stub('PlayingIndicator'),
    MuteTrigger: stub('MuteTrigger'),
    VolumeIndicator: stub('VolumeIndicator'),
    Time: stub('Time'),
    FullscreenTrigger: stub('FullscreenTrigger'),
    FullscreenIndicator: stub('FullscreenIndicator'),
    Seek: stub('Seek'),
    Track: stub('Track'),
    SeekBuffer: stub('SeekBuffer'),
    Range: stub('Range'),
    Thumb: stub('Thumb'),
  };
});

vi.mock('@livepeer/react/assets', () => ({
  PlayIcon: () => null,
  PauseIcon: () => null,
  MuteIcon: () => null,
  UnmuteIcon: () => null,
  EnterFullscreenIcon: () => null,
  ExitFullscreenIcon: () => null,
}));

vi.mock('@/context/VideoContext', () => ({
  useVideo: () => ({ currentPlayingId: '', setCurrentPlayingId: vi.fn() }),
}));

vi.mock('./Player.css', () => ({}));

vi.mock('./Subtitles', () => ({ SubtitlesControl: () => null }));
vi.mock('./CreativeBrandOverlay', () => ({ CreativeBrandOverlay: () => null }));
vi.mock('./ShoppableOverlay', () => ({ ShoppableOverlay: () => null }));
vi.mock('@/components/Live/FloatingTipHearts', () => ({
  FloatingTipHearts: () => null,
}));
vi.mock('@/lib/utils/video-controls', () => ({
  safelyPauseVideo: vi.fn(async () => undefined),
}));
vi.mock('@/lib/video-provider/frameworks/hls-diagnostics', () => ({
  frameworksHlsDiagnostics: vi.fn(() => ({})),
}));
vi.mock('@/lib/utils/logger', () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { Player } from './Player';

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.rootProps.length = 0;
  mocks.videoProps.length = 0;
  mocks.volumeIndicatorMatchers.length = 0;
  mocks.playFn.mockClear();
  Object.defineProperty(window.HTMLMediaElement.prototype, 'play', {
    configurable: true,
    writable: true,
    value: mocks.playFn,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Player one-tap autoplay', () => {
  it('starts muted with autoplay so phones allow the start', async () => {
    await act(async () => {
      root.render(
        <Player
          src={[{ src: 'https://example.com/video.m3u8' }] as any}
          title="Test video"
        />,
      );
    });

    expect(mocks.rootProps.at(-1)).toMatchObject({ autoPlay: true, volume: 0 });
    expect(mocks.videoProps.at(-1)).toMatchObject({
      muted: true,
      playsInline: true,
    });
    // The fallback kicks off muted playback itself when the source arrives
    // after the tap gesture expired.
    expect(mocks.playFn).toHaveBeenCalled();
  });

  it('shows a Tap to unmute pill while the video is muted', async () => {
    await act(async () => {
      root.render(
        <Player
          src={[{ src: 'https://example.com/video.m3u8' }] as any}
          title="Test video"
        />,
      );
    });

    expect(mocks.volumeIndicatorMatchers).toContain(false);
    expect(container.textContent).toContain('Tap to unmute');
  });

  it('starts unmuted without autoplay when autoPlay={false} and configures VOD HLS buffering', async () => {
    await act(async () => {
      root.render(
        <Player
          src={[{ src: 'https://example.com/video.m3u8' }] as any}
          title="Stage 2 preview"
          autoPlay={false}
          lowLatency={false}
        />,
      );
    });

    expect(mocks.rootProps.at(-1)).toMatchObject({
      autoPlay: false,
      volume: 1,
      lowLatency: false,
    });
    expect(mocks.videoProps.at(-1)).toMatchObject({
      muted: false,
      playsInline: true,
      hlsConfig: expect.objectContaining({
        startFragPrefetch: true,
        lowLatencyMode: false,
      }),
    });
    expect(mocks.playFn).not.toHaveBeenCalled();
  });
});
