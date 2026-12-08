/** @vitest-environment jsdom */
import React, { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoProvider } from '@/context/VideoContext';

vi.mock('./CreativeBrandOverlay', () => ({ CreativeBrandOverlay: () => null }));
vi.mock('@livepeer/react/assets', () => ({
  PlayIcon: () => null,
  PauseIcon: () => null,
  MuteIcon: () => null,
  UnmuteIcon: () => null,
}));

const useStoreMock = vi.fn(
  (_store: unknown,
  selector: (state: { error: { type: string } | null }) => unknown) =>
    selector({ error: { type: 'playback' } }),
);

vi.mock('@livepeer/react/player', () => {
  const Box = ({ children, className }: { children?: React.ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  );
  return {
    useMediaContext: () => ({ store: {} }),
    useStore: (
      store: unknown,
      selector: (state: { error: { type: string } | null }) => unknown,
    ) => useStoreMock(store, selector),
    Root: ({ children }: { children?: React.ReactNode }) => (
      <div data-player-root>{children}</div>
    ),
    Container: Box,
    Video: ({ title }: { title?: string }) => <video title={title} />,
    PlayPauseTrigger: ({ onClick }: { onClick?: () => void }) => (
      <button type="button" onClick={onClick}>
        Play or pause
      </button>
    ),
    MuteTrigger: ({ onClick }: { onClick?: () => void }) => (
      <button type="button" onClick={onClick}>
        Mute
      </button>
    ),
    LoadingIndicator: ({
      children,
      className,
      style,
    }: {
      children?: React.ReactNode;
      className?: string;
      style?: React.CSSProperties;
    }) => (
      <div className={className} style={style} data-loading-indicator>
        {children}
      </div>
    ),
    ErrorIndicator: ({
      children,
      className,
    }: {
      children?: React.ReactNode;
      className?: string;
    }) => (
      <div className={className} data-visible="true" data-error-indicator>
        {children}
      </div>
    ),
    PlayingIndicator: () => null,
    VolumeIndicator: () => null,
  };
});

import { HeroPlayer } from './HeroPlayer';

let root: Root;
let container: HTMLDivElement;
const reloadMock = vi.fn();
const sources = [{ type: 'hls', src: 'https://example.test/hero.m3u8' }] as const;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  reloadMock.mockClear();
  vi.stubGlobal('location', {
    ...window.location,
    reload: reloadMock,
  } as Location);
  useStoreMock.mockImplementation((_store, selector) =>
    selector({ error: { type: 'playback' } }),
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

async function renderHeroPlayer() {
  await act(async () => {
    root.render(
      <StrictMode>
        <VideoProvider>
          <HeroPlayer src={[...sources]} title="Hero clip" playbackId="hero-playback" />
        </VideoProvider>
      </StrictMode>,
    );
  });
}

function getLoader() {
  return container.querySelector('[data-loading-indicator]');
}

describe('HeroPlayer loading indicator', () => {
  it('hides the loader in the error state without inline display:flex', async () => {
    await renderHeroPlayer();

    const loader = getLoader();
    expect(loader).not.toBeNull();
    expect(loader?.className).toContain('hidden');
    expect(loader?.className).not.toMatch(/\bflex\b/);
    expect(loader?.getAttribute('style')).toBeNull();
  });

  it('shows the loader with flex when playback has not errored', async () => {
    useStoreMock.mockImplementation((_store, selector) => selector({ error: null }));

    await renderHeroPlayer();

    const loader = getLoader();
    expect(loader).not.toBeNull();
    expect(loader?.className).toContain('flex');
    expect(loader?.className).not.toContain('hidden');
    expect(loader?.getAttribute('style')).toBeNull();
  });
});

it('shows the error overlay above controls and handles refresh clicks', async () => {
  await renderHeroPlayer();

  const errorIndicator = container.querySelector('.hero-error-indicator');
  expect(errorIndicator).not.toBeNull();
  expect(errorIndicator?.className).toContain('z-40');

  const controlsOverlay = container.querySelector('.hero-player-controls');
  expect(controlsOverlay).not.toBeNull();
  expect(controlsOverlay?.className).toContain('pointer-events-none');

  const refreshButton = Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent === 'Refresh',
  );
  expect(refreshButton).toBeDefined();
  await act(async () => refreshButton!.click());
  expect(reloadMock).toHaveBeenCalledTimes(1);

  const playButton = Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent === 'Play or pause',
  );
  expect(playButton).toBeDefined();
  await act(async () => playButton!.click());
  expect(reloadMock).toHaveBeenCalledTimes(1);
});