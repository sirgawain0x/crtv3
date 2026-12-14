/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/image', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('img', { ...props, 'data-testid': 'mock-next-image' }),
}));

vi.mock('@/components/ui/gateway-image', () => ({
  GatewayImage: (props: Record<string, any>) => {
    React.useEffect(() => {
      props.onLoad?.();
    }, []);
    return React.createElement('img', {
      src: props.src,
      alt: props.alt,
      'data-testid': 'mock-gateway-image',
    });
  },
}));

vi.mock('@/components/Player/Player', () => ({
  Player: () => React.createElement('div', { 'data-testid': 'mock-player' }),
  PlayerLoading: ({ title }: { title: string }) =>
    React.createElement('div', { 'data-testid': 'mock-player-loading' }, title),
}));

vi.mock('@/lib/utils/thumbnail', () => ({
  getThumbnailUrl: vi.fn(async () => null),
}));

vi.mock('@/lib/utils/video-assets-client', () => ({
  fetchVideoAssetByPlaybackId: vi.fn(async () => null),
}));

vi.mock('@/lib/utils/logger', () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import VideoThumbnail from './VideoThumbnail';

type ObserverCallback = (entries: Array<{ isIntersecting: boolean }>) => void;

let observerCallbacks: ObserverCallback[];
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  observerCallbacks = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      callback: ObserverCallback;
      constructor(callback: ObserverCallback) {
        this.callback = callback;
        observerCallbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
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

function fireIntersection(isIntersecting: boolean) {
  for (const callback of observerCallbacks) {
    callback([{ isIntersecting }]);
  }
}

const baseProps = {
  playbackId: 'playback-123',
  src: null,
  title: 'Test video',
  assetId: 'asset-123',
  initialThumbnailUrl: 'https://example.com/thumb.jpg',
};

describe('VideoThumbnail one-tap prefetch', () => {
  it('requests the playback source as soon as the card is on screen', async () => {
    const onRequestPlayback = vi.fn();

    await act(async () => {
      root.render(
        <VideoThumbnail {...baseProps} onRequestPlayback={onRequestPlayback} />,
      );
    });

    expect(onRequestPlayback).not.toHaveBeenCalled();

    await act(async () => {
      fireIntersection(true);
    });

    expect(onRequestPlayback).toHaveBeenCalled();
  });

  it('requests the playback source on finger down, before the tap', async () => {
    const onRequestPlayback = vi.fn();

    await act(async () => {
      root.render(
        <VideoThumbnail {...baseProps} onRequestPlayback={onRequestPlayback} />,
      );
    });
    onRequestPlayback.mockClear();

    const card = container.firstElementChild as HTMLElement;
    await act(async () => {
      card.dispatchEvent(new Event('touchstart', { bubbles: true }));
    });

    expect(onRequestPlayback).toHaveBeenCalledTimes(1);
  });

  it('plays at once on tap when the source was already prefetched', async () => {
    const src = [{ src: 'https://example.com/video.m3u8', type: 'video/m3u8' }] as any;

    await act(async () => {
      root.render(
        <VideoThumbnail
          {...baseProps}
          src={src}
          playbackLoading={false}
          onRequestPlayback={() => {}}
        />,
      );
    });

    const card = container.firstElementChild as HTMLElement;
    await act(async () => {
      card.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(container.querySelector('[data-testid="mock-player"]')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="mock-player-loading"]'),
    ).toBeNull();
  });
});
