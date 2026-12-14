/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  volumeIndicatorMatchers: [] as unknown[],
}));

vi.mock('@livepeer/react/player', () => ({
  VolumeIndicator: ({ children, matcher }: any) => {
    mocks.volumeIndicatorMatchers.push(matcher);
    return <div data-testid="mock-volume-indicator">{children}</div>;
  },
  MuteTrigger: ({ children, ...props }: any) => (
    <button type="button" data-testid="mock-mute-trigger" {...props}>
      {children}
    </button>
  ),
}));

vi.mock('@livepeer/react/assets', () => ({
  UnmuteIcon: () => null,
}));

import { UnmutePill } from './UnmutePill';

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.volumeIndicatorMatchers.length = 0;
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

describe('UnmutePill', () => {
  it('shows only while muted and toggles sound on tap', async () => {
    await act(async () => {
      root.render(<UnmutePill />);
    });

    expect(mocks.volumeIndicatorMatchers).toEqual([false]);
    expect(container.textContent).toContain('Tap to unmute');
    const trigger = container.querySelector(
      '[data-testid="mock-mute-trigger"]',
    ) as HTMLButtonElement;
    expect(trigger?.getAttribute('aria-label')).toBe('Tap to unmute');
  });
});
