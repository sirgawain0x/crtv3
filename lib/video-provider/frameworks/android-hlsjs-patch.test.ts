// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Imported by relative path: the package exports map blocks subpath imports,
// and a loud failure here is desirable if an SDK upgrade moves this file.
import { HlsJsPlayerImpl } from '../../../node_modules/@livepeer-frameworks/player-core/dist/esm/players/HlsJsPlayer.js';

const ANDROID_13_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const ANDROID_6_UA =
  'Mozilla/5.0 (Linux; Android 6.0; Nexus 5 Build/MRA58N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const HLS_MIME = 'html5/application/vnd.apple.mpegurl';
// http: source to match the jsdom page protocol (the SDK rejects protocol mismatches).
const SOURCE = { url: 'http://foghorn.frameworks.network/play/x/hls/index.m3u8' };
// Empty track list: the player assumes standard tracks (matches SDK behavior pre-metadata).
const STREAM_INFO = { meta: { tracks: [] }, source: [SOURCE] };

function setUserAgent(ua: string) {
  Object.defineProperty(window.navigator, 'userAgent', {
    value: ua,
    configurable: true,
  });
}

describe('Android hls.js patch (@livepeer-frameworks/player-core)', () => {
  const originalUA = window.navigator.userAgent;

  beforeEach(() => {
    // Modern mobile Chrome has MSE; jsdom does not, so stub the feature probe
    // directly on window (the SDK checks `"MediaSource" in window`).
    Object.defineProperty(window, 'MediaSource', {
      value: class {},
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    setUserAgent(originalUA);
    delete (window as any).MediaSource;
    vi.unstubAllGlobals();
  });

  it('accepts modern Android mobile (Android 8+) for hls.js playback', () => {
    setUserAgent(ANDROID_13_UA);
    const player = new (HlsJsPlayerImpl as any)();
    expect(player.isBrowserSupported(HLS_MIME, SOURCE, STREAM_INFO)).not.toBe(
      false
    );
  });

  it('keeps the old behavior on pre-8.0 Android', () => {
    setUserAgent(ANDROID_6_UA);
    const player = new (HlsJsPlayerImpl as any)();
    expect(
      player.isBrowserSupported(HLS_MIME, SOURCE, STREAM_INFO)
    ).toBe(false);
  });

  it('still accepts desktop Chrome', () => {
    setUserAgent(DESKTOP_UA);
    const player = new (HlsJsPlayerImpl as any)();
    expect(player.isBrowserSupported(HLS_MIME, SOURCE, STREAM_INFO)).not.toBe(
      false
    );
  });
});
