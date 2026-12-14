// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ANDROID_HLSJS_MIN_MAJOR,
  androidMajorFromUserAgent,
  hasBaselineMseAvcSupport,
  installAndroidHlsJsCompat,
  isModernAndroid,
  wrapHlsJsInstanceForAndroid,
  wrapManagerHlsJsInstances,
} from './android-player-compat';

// Imported by relative path (same approach as the retired patch test): the
// package exports map blocks subpath imports, and a loud failure here is
// desirable if an SDK upgrade moves these files.
import { PlayerManager } from '../../../node_modules/@livepeer-frameworks/player-core/dist/esm/core/PlayerManager.js';
import { HlsJsPlayerImpl } from '../../../node_modules/@livepeer-frameworks/player-core/dist/esm/players/HlsJsPlayer.js';
import { VideoJsPlayerImpl } from '../../../node_modules/@livepeer-frameworks/player-core/dist/esm/players/VideoJsPlayer.js';

const PIXEL_FROZEN_UA =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36';
const ANDROID_13_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const ANDROID_8_UA =
  'Mozilla/5.0 (Linux; Android 8.0.0; Pixel Build/OPR6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const ANDROID_7_UA =
  'Mozilla/5.0 (Linux; Android 7.0; Nexus 5 Build/MRA58N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

const HLS_MIME = 'html5/application/vnd.apple.mpegurl';
// http: source to match the jsdom page protocol (the SDK rejects protocol mismatches).
const SOURCE = { type: HLS_MIME, url: 'http://foghorn.frameworks.network/play/x/hls/index.m3u8' };
const STREAM_INFO = {
  type: 'vod',
  meta: { tracks: [{ type: 'video' }, { type: 'audio' }] },
  source: [SOURCE],
};

function setUserAgent(ua: string) {
  Object.defineProperty(window.navigator, 'userAgent', { value: ua, configurable: true });
}

function stubMediaSource(isTypeSupported?: (mime: string) => boolean) {
  const stub: Record<string, unknown> = {};
  if (isTypeSupported) stub.isTypeSupported = isTypeSupported;
  Object.defineProperty(window, 'MediaSource', {
    value: stub,
    configurable: true,
    writable: true,
  });
}

function makePlayer(shortname: string, verdict: unknown) {
  return {
    capability: { shortname, name: `${shortname} (test double)`, priority: shortname === 'videojs' ? 2 : 3 },
    isMimeSupported: (mime: string) => mime === HLS_MIME,
    isBrowserSupported: vi.fn(() => verdict),
  };
}

describe('androidMajorFromUserAgent', () => {
  it('parses frozen and full Android versions', () => {
    expect(androidMajorFromUserAgent(PIXEL_FROZEN_UA)).toBe(10);
    expect(androidMajorFromUserAgent(ANDROID_13_UA)).toBe(13);
    expect(androidMajorFromUserAgent(ANDROID_8_UA)).toBe(8);
    expect(androidMajorFromUserAgent(ANDROID_7_UA)).toBe(7);
  });

  it('returns 0 for non-Android, empty, and malformed input', () => {
    expect(ANDROID_HLSJS_MIN_MAJOR).toBe(8);
    expect(androidMajorFromUserAgent(DESKTOP_UA)).toBe(0);
    expect(androidMajorFromUserAgent(IPHONE_UA)).toBe(0);
    expect(androidMajorFromUserAgent('')).toBe(0);
    expect(androidMajorFromUserAgent('Android')).toBe(0);
  });
});

describe('isModernAndroid', () => {
  it.each([
    [PIXEL_FROZEN_UA, true],
    [ANDROID_13_UA, true],
    [ANDROID_8_UA, true],
    [ANDROID_7_UA, false],
    [DESKTOP_UA, false],
    [IPHONE_UA, false],
  ])('classifies %s as %s', (ua, expected) => {
    expect(isModernAndroid(ua as string)).toBe(expected);
  });
});

describe('hasBaselineMseAvcSupport', () => {
  afterEach(() => {
    delete (window as any).MediaSource;
  });

  it('fails closed without MediaSource or the probe function', () => {
    expect(hasBaselineMseAvcSupport()).toBe(false);
    stubMediaSource();
    expect(hasBaselineMseAvcSupport()).toBe(false);
  });

  it('probes baseline AVC and survives probe throws', () => {
    const probe = vi.fn(() => true);
    stubMediaSource(probe);
    expect(hasBaselineMseAvcSupport()).toBe(true);
    expect(probe).toHaveBeenCalledWith('video/mp4;codecs="avc1.42E01E"');
    stubMediaSource(() => {
      throw new Error('nope');
    });
    expect(hasBaselineMseAvcSupport()).toBe(false);
  });
});

describe('wrapHlsJsInstanceForAndroid', () => {
  afterEach(() => {
    delete (window as any).MediaSource;
  });

  it('rejects invalid inputs', () => {
    expect(wrapHlsJsInstanceForAndroid(null, undefined)).toBe(false);
    expect(wrapHlsJsInstanceForAndroid({} as any, undefined)).toBe(false);
  });

  it('re-evaluates a gate rejection through the delegate', () => {
    stubMediaSource(() => true);
    const hlsjs = makePlayer('hlsjs', false);
    const videojs = makePlayer('videojs', ['video', 'audio']);
    expect(wrapHlsJsInstanceForAndroid(hlsjs, videojs)).toBe(true);
    expect(hlsjs.isBrowserSupported(HLS_MIME, SOURCE, STREAM_INFO)).toEqual(['video', 'audio']);
    expect(videojs.isBrowserSupported).toHaveBeenCalledTimes(1);
  });

  it('keeps genuine passes and genuine rejections untouched', () => {
    stubMediaSource(() => true);
    const passing = makePlayer('hlsjs', ['video']);
    const delegate = makePlayer('videojs', ['video', 'audio']);
    wrapHlsJsInstanceForAndroid(passing, delegate);
    expect(passing.isBrowserSupported(HLS_MIME, SOURCE, STREAM_INFO)).toEqual(['video']);
    expect(delegate.isBrowserSupported).not.toHaveBeenCalled();

    const rejected = makePlayer('hlsjs', false);
    const strict = makePlayer('videojs', false);
    wrapHlsJsInstanceForAndroid(rejected, strict);
    expect(rejected.isBrowserSupported(HLS_MIME, SOURCE, STREAM_INFO)).toBe(false);
  });

  it('fails closed on broken MSE, missing delegate, and throws', () => {
    const hlsjs = makePlayer('hlsjs', false);
    const videojs = makePlayer('videojs', ['video', 'audio']);
    wrapHlsJsInstanceForAndroid(hlsjs, videojs);
    // No MediaSource stubbed: MSE sanity fails, verdict stays rejected.
    expect(hlsjs.isBrowserSupported(HLS_MIME, SOURCE, STREAM_INFO)).toBe(false);

    stubMediaSource(() => true);
    const lonely = makePlayer('hlsjs', false);
    wrapHlsJsInstanceForAndroid(lonely, undefined);
    expect(lonely.isBrowserSupported(HLS_MIME, SOURCE, STREAM_INFO)).toBe(false);

    const throwing = makePlayer('hlsjs', false);
    const badDelegate = makePlayer('videojs', ['video']);
    badDelegate.isBrowserSupported = vi.fn(() => {
      throw new Error('delegate blew up');
    });
    wrapHlsJsInstanceForAndroid(throwing, badDelegate);
    expect(throwing.isBrowserSupported(HLS_MIME, SOURCE, STREAM_INFO)).toBe(false);
  });

  it('wraps idempotently', () => {
    stubMediaSource(() => true);
    const hlsjs = makePlayer('hlsjs', false);
    const videojs = makePlayer('videojs', ['video', 'audio']);
    expect(wrapHlsJsInstanceForAndroid(hlsjs, videojs)).toBe(true);
    expect(wrapHlsJsInstanceForAndroid(hlsjs, videojs)).toBe(true);
    hlsjs.isBrowserSupported(HLS_MIME, SOURCE, STREAM_INFO);
    // One delegation per verdict call, not one per wrap call.
    expect(videojs.isBrowserSupported).toHaveBeenCalledTimes(1);
  });

  it('strips auth headers before delegating, without mutating inputs', () => {
    stubMediaSource(() => true);
    const hlsjs = makePlayer('hlsjs', false);
    const seen: Array<{ source: any; streamInfo: any }> = [];
    const videojs = makePlayer('videojs', ['video', 'audio']);
    videojs.isBrowserSupported = vi.fn((_mime: string, source: any, streamInfo: any) => {
      seen.push({ source, streamInfo });
      return ['video', 'audio'];
    });
    const authedSource = { ...SOURCE, headers: { Authorization: 'Bearer test-jwt' } };
    wrapHlsJsInstanceForAndroid(hlsjs, videojs);
    expect(hlsjs.isBrowserSupported(HLS_MIME, authedSource, STREAM_INFO)).toEqual([
      'video',
      'audio',
    ]);
    expect(seen).toHaveLength(1);
    expect('headers' in seen[0].source).toBe(false);
    expect(seen[0].source.url).toBe(SOURCE.url);
    // The caller's objects are untouched.
    expect(authedSource.headers).toEqual({ Authorization: 'Bearer test-jwt' });
  });

  it('defaults missing track metadata before delegating', () => {
    stubMediaSource(() => true);
    for (const streamInfo of [
      { type: 'vod', meta: {}, source: [SOURCE] },
      { type: 'vod', source: [SOURCE] },
    ]) {
      const hlsjs = makePlayer('hlsjs', false);
      const seen: any[] = [];
      const videojs = makePlayer('videojs', ['video', 'audio']);
      videojs.isBrowserSupported = vi.fn((_mime: string, _source: any, info: any) => {
        seen.push(info);
        return ['video', 'audio'];
      });
      wrapHlsJsInstanceForAndroid(hlsjs, videojs);
      expect(hlsjs.isBrowserSupported(HLS_MIME, SOURCE, streamInfo)).toEqual(['video', 'audio']);
      expect(seen[0].meta.tracks).toEqual([]);
    }
  });

  it('delegates header-authed sources through the real VideoJS probe', () => {
    stubMediaSource(() => true);
    // jsdom reports no codec support; emulate a capable device.
    const canPlayType = vi.spyOn(window.HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
    try {
      const hlsjs = makePlayer('hlsjs', false);
      const realVideojs: any = new (VideoJsPlayerImpl as any)();
      wrapHlsJsInstanceForAndroid(hlsjs, realVideojs);
      const authedSource = { ...SOURCE, headers: { Authorization: 'Bearer test-jwt' } };
      const codedInfo = {
        type: 'vod',
        meta: {
          tracks: [
            { type: 'video', codec: 'H264', codecstring: 'avc1.42E01E' },
            { type: 'audio', codec: 'AAC', codecstring: 'mp4a.40.2' },
          ],
        },
        source: [SOURCE],
      };
      // The real probe rejects headers outright; stripping recovers compatibility.
      expect(realVideojs.isBrowserSupported(HLS_MIME, authedSource, codedInfo)).toBe(false);
      expect(hlsjs.isBrowserSupported(HLS_MIME, authedSource, codedInfo)).toEqual([
        'video',
        'audio',
      ]);
    } finally {
      canPlayType.mockRestore();
    }
  });

  it('delegates missing track metadata through the real VideoJS probe', () => {
    stubMediaSource(() => true);
    const hlsjs = makePlayer('hlsjs', false);
    const realVideojs: any = new (VideoJsPlayerImpl as any)();
    wrapHlsJsInstanceForAndroid(hlsjs, realVideojs);
    const noTracks = { type: 'vod', meta: {}, source: [SOURCE] };
    // The real probe throws on missing tracks; normalization recovers compatibility.
    expect(() => realVideojs.isBrowserSupported(HLS_MIME, SOURCE, noTracks)).toThrow();
    expect(hlsjs.isBrowserSupported(HLS_MIME, SOURCE, noTracks)).toEqual(['video', 'audio']);
  });
});

describe('wrapManagerHlsJsInstances', () => {
  it('returns false without a player registry or hlsjs entry', () => {
    expect(wrapManagerHlsJsInstances(null)).toBe(false);
    expect(wrapManagerHlsJsInstances({})).toBe(false);
    expect(wrapManagerHlsJsInstances({ players: new Map() })).toBe(false);
  });
});

describe('installAndroidHlsJsCompat', () => {
  const originalUA = window.navigator.userAgent;
  const originalCompute = (PlayerManager as any).prototype.computeAllCombinations;
  const MANAGER_PATCHED = Symbol.for('crtv3.androidPlayerCompat.managerPatched');

  beforeEach(() => {
    stubMediaSource(() => true);
  });

  afterEach(() => {
    setUserAgent(originalUA);
    delete (window as any).MediaSource;
    (PlayerManager as any).prototype.computeAllCombinations = originalCompute;
    delete (PlayerManager as any).prototype[MANAGER_PATCHED];
    vi.unstubAllGlobals();
  });

  it('is a no-op off modern Android', () => {
    for (const ua of [DESKTOP_UA, IPHONE_UA, ANDROID_7_UA, '']) {
      setUserAgent(ua);
      expect(installAndroidHlsJsCompat(PlayerManager)).toBe(false);
    }
    expect((PlayerManager as any).prototype.computeAllCombinations).toBe(originalCompute);
  });

  it('refuses to install without baseline MSE/AVC', () => {
    setUserAgent(ANDROID_13_UA);
    delete (window as any).MediaSource;
    expect(installAndroidHlsJsCompat(PlayerManager)).toBe(false);
  });

  it('refuses invalid manager classes', () => {
    setUserAgent(ANDROID_13_UA);
    expect(installAndroidHlsJsCompat(null)).toBe(false);
    expect(installAndroidHlsJsCompat({})).toBe(false);
  });

  function buildManager() {
    const manager = new (PlayerManager as any)();
    manager.players = new Map<string, unknown>([
      ['hlsjs', makePlayer('hlsjs', false)],
      ['videojs', makePlayer('videojs', ['video', 'audio'])],
    ]);
    return manager;
  }

  it('flips the hlsjs combination to compatible through real selection', () => {
    setUserAgent(ANDROID_13_UA);
    expect(installAndroidHlsJsCompat(PlayerManager)).toBe(true);
    expect(installAndroidHlsJsCompat(PlayerManager)).toBe(true);
    const combos = buildManager().computeAllCombinations(STREAM_INFO, 'quality');
    const hlsjs = combos.find((combo: any) => combo.player === 'hlsjs');
    expect(hlsjs.compatible).toBe(true);
    expect(hlsjs.scoreBreakdown.trackTypes).toEqual(['video', 'audio']);
  });

  it('leaves genuinely unplayable content rejected', () => {
    setUserAgent(PIXEL_FROZEN_UA);
    expect(installAndroidHlsJsCompat(PlayerManager)).toBe(true);
    const manager = new (PlayerManager as any)();
    manager.players = new Map<string, unknown>([
      ['hlsjs', makePlayer('hlsjs', false)],
      ['videojs', makePlayer('videojs', false)],
    ]);
    const combos = manager.computeAllCombinations(STREAM_INFO, 'quality');
    expect(combos.find((combo: any) => combo.player === 'hlsjs').compatible).toBe(false);
  });

  it('recovers the real SDK hls.js implementation on modern Android', () => {
    setUserAgent(ANDROID_13_UA);
    const realHlsjs: any = new (HlsJsPlayerImpl as any)();
    const delegate = makePlayer('videojs', ['video', 'audio']);
    expect(wrapHlsJsInstanceForAndroid(realHlsjs, delegate)).toBe(true);
    // Holds whether or not the local checkout carries the old file patch:
    // patched originals pass directly, unpatched originals recover by delegation.
    expect(realHlsjs.isBrowserSupported(HLS_MIME, SOURCE, STREAM_INFO)).toBeTruthy();
  });
});
