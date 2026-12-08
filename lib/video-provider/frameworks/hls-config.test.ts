import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Src } from '@livepeer/react';
import {
  buildFrameworksHlsConfig,
  extractFrameworksProviderTokens,
  isFrameworksPlaybackSources,
  isVerifiedFrameworksHost,
  normalizeFrameworksHlsUrl,
  shouldRetryFrameworksHlsRequest,
} from './hls-config';

function makeSource(src: string): Src {
  return {
    src,
    type: 'hls',
    mime: 'application/vnd.apple.mpegurl',
    width: null,
    height: null,
  } as Src;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('FrameWorks HLS compatibility layer', () => {
  it('validates verified FrameWorks HTTPS hosts only', () => {
    expect(isVerifiedFrameworksHost('https://edge-us-1.media-us-1.frameworks.network/hls/vod/index.m3u8')).toBe(true);
    expect(isVerifiedFrameworksHost('https://foghorn.frameworks.network/play/abc/hls/index.m3u8')).toBe(true);
    expect(isVerifiedFrameworksHost('https://edge-us-1.frameworks.network:443/hls/vod/index.m3u8')).toBe(true);

    expect(isVerifiedFrameworksHost('http://edge-us-1.frameworks.network/hls/vod/index.m3u8')).toBe(false);
    expect(isVerifiedFrameworksHost('https://frameworks.network.attacker.example/hls/index.m3u8')).toBe(false);
    expect(isVerifiedFrameworksHost('https://user:pass@edge.frameworks.network/hls/index.m3u8')).toBe(false);
    expect(isVerifiedFrameworksHost('https://edge.frameworks.network:8443/hls/index.m3u8')).toBe(false);
    expect(isVerifiedFrameworksHost('https://livepeercdn.studio/hls/abc/index.m3u8')).toBe(false);
    expect(isVerifiedFrameworksHost('not a url')).toBe(false);
  });

  it('removes duplicate Livepeer tkn while preserving the provider tkn, fwjwt, and other query params', () => {
    const providerSourceUrl =
      'https://edge-us-1.media-us-1.frameworks.network/hls/vod/index.m3u8?tkn=provider-session&fwjwt=viewer-jwt&quality=high';
    const providerTokens = extractFrameworksProviderTokens([makeSource(providerSourceUrl)]);
    const sdkMutatedUrl = `${providerSourceUrl}&tkn=livepeer-sdk-random`;

    const normalized = normalizeFrameworksHlsUrl(sdkMutatedUrl, providerTokens);
    const parsed = new URL(normalized);

    expect(parsed.searchParams.getAll('tkn')).toEqual(['provider-session']);
    expect(parsed.searchParams.get('fwjwt')).toBe('viewer-jwt');
    expect(parsed.searchParams.get('quality')).toBe('high');
    expect([...parsed.searchParams.keys()]).toEqual(['tkn', 'fwjwt', 'quality']);
  });

  it('prefers the provider token even if the extra tkn appears first', () => {
    const providerSourceUrl =
      'https://edge-us-1.media-us-1.frameworks.network/hls/vod/index.m3u8?tkn=provider-session&fwjwt=viewer-jwt';
    const providerTokens = extractFrameworksProviderTokens([makeSource(providerSourceUrl)]);
    const reorderedUrl =
      'https://edge-us-1.media-us-1.frameworks.network/hls/vod/index.m3u8?fwjwt=viewer-jwt&tkn=sdk-token&tkn=provider-session';

    const normalized = normalizeFrameworksHlsUrl(reorderedUrl, providerTokens);
    const parsed = new URL(normalized);

    expect(parsed.searchParams.getAll('tkn')).toEqual(['provider-session']);
    expect(parsed.searchParams.get('fwjwt')).toBe('viewer-jwt');
  });

  it('preserves single-tkn child playlists and segment requests verbatim', () => {
    const providerTokens = new Set(['provider-session']);
    const mediaPlaylist =
      'https://edge-us-1.media-us-1.frameworks.network/hls/vod/720p/index.m3u8?tkn=provider-session&fwjwt=viewer-jwt';
    const segmentUrl =
      'https://edge-us-1.media-us-1.frameworks.network/hls/vod/720p/seg0001.ts?tkn=provider-session';

    expect(normalizeFrameworksHlsUrl(mediaPlaylist, providerTokens)).toBe(mediaPlaylist);
    expect(normalizeFrameworksHlsUrl(segmentUrl, providerTokens)).toBe(segmentUrl);
  });

  it('leaves non-FrameWorks Livepeer URLs unmodified and skips custom xhrSetup for Livepeer sources', () => {
    const livepeerUrl =
      'https://livepeercdn.studio/hls/abc123/index.m3u8?tkn=one&tkn=two&jwt=lp-jwt';
    expect(normalizeFrameworksHlsUrl(livepeerUrl, new Set(['one']))).toBe(livepeerUrl);

    const livepeerSources = [makeSource('https://livepeercdn.studio/hls/abc123/index.m3u8')];
    expect(isFrameworksPlaybackSources(livepeerSources)).toBe(false);
    expect(buildFrameworksHlsConfig(livepeerSources)).toBeUndefined();

    const baseConfig = { manifestLoadingMaxRetry: 4 };
    expect(buildFrameworksHlsConfig(livepeerSources, { baseConfig })).toBe(baseConfig);
  });

  it('configures CORS-safe xhrSetup that opens normalized manifest URLs without adding Livepeer headers', async () => {
    const sourceUrl =
      'https://edge-us-1.media-us-1.frameworks.network/hls/vod/index.m3u8?tkn=provider-session&fwjwt=viewer-jwt';
    const config = buildFrameworksHlsConfig([makeSource(sourceUrl)], { enableDiagnostics: false });

    expect(config).toBeDefined();
    expect(typeof config?.xhrSetup).toBe('function');

    const open = vi.fn();
    const setRequestHeader = vi.fn();
    const xhr = {
      readyState: 0,
      open,
      setRequestHeader,
      addEventListener: vi.fn(),
    } as unknown as XMLHttpRequest;

    await config?.xhrSetup?.(xhr, `${sourceUrl}&tkn=livepeer-sdk-random`);

    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith('GET', sourceUrl, true);
    expect(setRequestHeader).not.toHaveBeenCalled();

    // Subsequent single-tkn segment requests must not be reopened or stripped.
    open.mockClear();
    const segmentUrl =
      'https://edge-us-1.media-us-1.frameworks.network/hls/vod/seg0.ts?tkn=provider-session';
    await config?.xhrSetup?.(xhr, segmentUrl);
    expect(open).not.toHaveBeenCalled();
    expect(setRequestHeader).not.toHaveBeenCalled();
  });

  it('runs diagnostics on normalized URLs without leaking credentials when diagnostics are enabled', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sourceUrl =
      'https://edge-us-1.media-us-1.frameworks.network/hls/vod/index.m3u8?tkn=SECRET_PROVIDER&fwjwt=SECRET_JWT';
    const config = buildFrameworksHlsConfig([makeSource(sourceUrl)], { enableDiagnostics: true });

    const events: Record<string, () => void> = {};
    const xhr = {
      readyState: 0,
      status: 200,
      responseType: '',
      responseText: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\n720p/index.m3u8',
      responseURL: sourceUrl,
      open: vi.fn(),
      setRequestHeader: vi.fn(),
      getResponseHeader: () => 'application/vnd.apple.mpegurl',
      addEventListener: (name: string, fn: () => void) => {
        events[name] = fn;
      },
    } as unknown as XMLHttpRequest;

    await config?.xhrSetup?.(xhr, `${sourceUrl}&tkn=SECRET_SDK`);
    events.load?.();

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('"playable":true'));
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('SECRET_');
  });

  it('retries transient HTTP 503 and timeouts within bounds while stopping immediately on 401/403/CORS', () => {
    const sourceUrl =
      'https://edge-us-1.media-us-1.frameworks.network/hls/vod/index.m3u8?tkn=provider-session&fwjwt=viewer-jwt';
    const config = buildFrameworksHlsConfig([makeSource(sourceUrl)], { enableDiagnostics: false });
    const manifestRetry = config?.manifestLoadPolicy?.default.errorRetry;

    expect(manifestRetry).toBeTruthy();
    expect(manifestRetry?.maxNumRetry).toBe(3);

    // Transient 503 retries up to maxNumRetry.
    expect(
      shouldRetryFrameworksHlsRequest(manifestRetry, 0, false, { url: sourceUrl, code: 503 }),
    ).toBe(true);
    expect(
      shouldRetryFrameworksHlsRequest(manifestRetry, 2, false, { url: sourceUrl, code: 503 }),
    ).toBe(true);
    expect(
      shouldRetryFrameworksHlsRequest(manifestRetry, 3, false, { url: sourceUrl, code: 503 }),
    ).toBe(false);

    // Timeouts retry up to maxNumRetry.
    expect(
      shouldRetryFrameworksHlsRequest(manifestRetry, 0, true, { url: sourceUrl, code: 0 }),
    ).toBe(true);

    // Authorization denials and client errors never retry.
    expect(
      shouldRetryFrameworksHlsRequest(manifestRetry, 0, false, { url: sourceUrl, code: 401 }),
    ).toBe(false);
    expect(
      shouldRetryFrameworksHlsRequest(manifestRetry, 0, false, { url: sourceUrl, code: 403 }),
    ).toBe(false);
    expect(
      shouldRetryFrameworksHlsRequest(manifestRetry, 0, false, { url: sourceUrl, code: 404 }),
    ).toBe(false);

    // Online status 0 (CORS/network block) does not retry in a loop; offline status 0 retries.
    vi.stubGlobal('navigator', { onLine: true });
    expect(
      shouldRetryFrameworksHlsRequest(manifestRetry, 0, false, { url: sourceUrl, code: 0 }),
    ).toBe(false);

    vi.stubGlobal('navigator', { onLine: false });
    expect(
      shouldRetryFrameworksHlsRequest(manifestRetry, 0, false, { url: sourceUrl, code: 0 }),
    ).toBe(true);
  });
});

