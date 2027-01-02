import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlaybackAuthorizationError } from '@/lib/hooks/livepeer/useDetailPlaybackSources';
import { PLAYBACK_SOURCE_FRESH_MS } from '@/lib/utils/playback-prefetch';
import {
  decodeFrameworksJwtAudience,
  evictFrameworksPlaybackSession,
  fetchFrameworksPlaybackSession,
  isFrameworksPlaybackUrl,
} from './playback-session';

function makeJwtWithPayload(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.signature`;
}

afterEach(() => {
  evictFrameworksPlaybackSession();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('FrameWorks playback session helper', () => {
  it('extracts canonical playback audience from a viewer JWT and rejects malformed tokens', () => {
    const token = makeJwtWithPayload({ sub: 'viewer', aud: 'soORC6JjEknpRMw1' });
    expect(decodeFrameworksJwtAudience(token)).toBe('soORC6JjEknpRMw1');
    expect(decodeFrameworksJwtAudience('not-a-jwt')).toBeNull();
    expect(decodeFrameworksJwtAudience(makeJwtWithPayload({ sub: 'viewer' }))).toBeNull();
  });

  it('identifies FrameWorks playback URLs and rejects invalid or third-party hosts', () => {
    expect(
      isFrameworksPlaybackUrl('https://foghorn.frameworks.network/play/soORC6JjEknpRMw1/hls/index.m3u8'),
    ).toBe(true);
    expect(isFrameworksPlaybackUrl('https://frameworks.network/play/id/hls/index.m3u8')).toBe(true);
    expect(isFrameworksPlaybackUrl('https://livepeercdn.studio/hls/abc/index.m3u8')).toBe(false);
    expect(isFrameworksPlaybackUrl('https://evilframeworks.network/play/id.m3u8')).toBe(false);
    expect(isFrameworksPlaybackUrl('javascript:alert(1)')).toBe(false);
    expect(isFrameworksPlaybackUrl(null)).toBe(false);
    expect(isFrameworksPlaybackUrl('')).toBe(false);
  });

  it('requests a scoped JWT from /api/internal/sign-jwt and resolves canonical contentId', async () => {
    const signedToken = makeJwtWithPayload({ sub: '0xviewer', aud: 'fw-canonical-id' });
    const fetcher = vi.fn(
      async () => new Response(JSON.stringify({ token: signedToken }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetcher);

    const session = await fetchFrameworksPlaybackSession('legacy-playback-id', {
      authHeaders: { 'X-Wallet-Signature': 'proof' },
      companionAddress: '0xlinked',
    });

    expect(fetcher).toHaveBeenCalledWith(
      '/api/internal/sign-jwt',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          'X-Wallet-Signature': 'proof',
        }),
        body: JSON.stringify({
          playbackId: 'legacy-playback-id',
          companionAddress: '0xlinked',
        }),
      }),
    );
    expect(session).toEqual({
      contentId: 'fw-canonical-id',
      viewerJwt: signedToken,
    });
  });

  it('falls back to /api/livepeer/sign-jwt only on 404 and never retries 401/403 denials', async () => {
    const signedToken = makeJwtWithPayload({ aud: 'fw-fallback-id' });
    const fallbackFetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: signedToken }), { status: 200 }));
    vi.stubGlobal('fetch', fallbackFetcher);

    const session = await fetchFrameworksPlaybackSession('pb-1');
    expect(fallbackFetcher).toHaveBeenCalledTimes(2);
    expect(fallbackFetcher.mock.calls[1][0]).toBe('/api/livepeer/sign-jwt');
    expect(session.contentId).toBe('fw-fallback-id');

    const deniedFetcher = vi.fn(
      async () => new Response(JSON.stringify({ code: 'METOKEN_REQUIRED' }), { status: 403 }),
    );
    vi.stubGlobal('fetch', deniedFetcher);

    await expect(fetchFrameworksPlaybackSession('pb-denied')).rejects.toBeInstanceOf(
      PlaybackAuthorizationError,
    );
    expect(deniedFetcher).toHaveBeenCalledTimes(1);
  });

  describe('public browser session cache', () => {
    it('reuses cached public session across repeat calls (including companionAddress) in the browser', async () => {
      vi.stubGlobal('window', {});
      const now = 1_700_000_000_000;
      vi.spyOn(Date, 'now').mockReturnValue(now);
      const token = makeJwtWithPayload({
        aud: 'fw-cached',
        exp: Math.floor(now / 1000) + 3600,
      });
      const fetcher = vi.fn(
        async () => new Response(JSON.stringify({ token }), { status: 200 }),
      );
      vi.stubGlobal('fetch', fetcher);

      const first = await fetchFrameworksPlaybackSession('pb-cache-1');
      const second = await fetchFrameworksPlaybackSession('pb-cache-1', {
        companionAddress: '0xlinked',
      });

      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(second).toEqual(first);
    });

    it('evicts and refetches when bypassCache is true', async () => {
      vi.stubGlobal('window', {});
      const now = 1_700_000_000_000;
      vi.spyOn(Date, 'now').mockReturnValue(now);
      const token1 = makeJwtWithPayload({ aud: 'fw-1', exp: Math.floor(now / 1000) + 3600 });
      const token2 = makeJwtWithPayload({ aud: 'fw-2', exp: Math.floor(now / 1000) + 3600 });
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ token: token1 }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ token: token2 }), { status: 200 }));
      vi.stubGlobal('fetch', fetcher);

      const first = await fetchFrameworksPlaybackSession('pb-bypass');
      const second = await fetchFrameworksPlaybackSession('pb-bypass', { bypassCache: true });

      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(first.viewerJwt).toBe(token1);
      expect(second.viewerJwt).toBe(token2);
    });

    it('never reads or populates the public cache when authHeaders are present', async () => {
      vi.stubGlobal('window', {});
      const now = 1_700_000_000_000;
      vi.spyOn(Date, 'now').mockReturnValue(now);
      const authToken = makeJwtWithPayload({ aud: 'fw-auth', exp: Math.floor(now / 1000) + 3600 });
      const publicToken = makeJwtWithPayload({ aud: 'fw-pub', exp: Math.floor(now / 1000) + 3600 });
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ token: authToken }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ token: authToken }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ token: publicToken }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ token: authToken }), { status: 200 }));
      vi.stubGlobal('fetch', fetcher);

      // Auth request never writes to public cache
      await fetchFrameworksPlaybackSession('pb-auth', {
        authHeaders: { 'X-Wallet-Signature': 'sig' },
      });
      await fetchFrameworksPlaybackSession('pb-auth', {
        authHeaders: { 'X-Wallet-Signature': 'sig' },
      });
      expect(fetcher).toHaveBeenCalledTimes(2);

      // Public request writes to public cache
      const pub = await fetchFrameworksPlaybackSession('pb-auth');
      expect(pub.viewerJwt).toBe(publicToken);
      expect(fetcher).toHaveBeenCalledTimes(3);

      // Subsequent auth request does not read the cached public session
      const authed = await fetchFrameworksPlaybackSession('pb-auth', {
        authHeaders: { 'X-Wallet-Signature': 'sig' },
      });
      expect(authed.viewerJwt).toBe(authToken);
      expect(fetcher).toHaveBeenCalledTimes(4);
    });

    it('expires cached sessions according to JWT exp and PLAYBACK_SOURCE_FRESH_MS', async () => {
      vi.stubGlobal('window', {});
      const now = 1_700_000_000_000;
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
      const shortExpToken = makeJwtWithPayload({
        aud: 'fw-short',
        exp: Math.floor(now / 1000) + 180, // 3m (refreshes at 2m mark because of 60s buffer)
      });
      const noExpToken = makeJwtWithPayload({ aud: 'fw-noexp' });
      const refreshedToken = makeJwtWithPayload({ aud: 'fw-refreshed' });
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ token: shortExpToken }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ token: noExpToken }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ token: refreshedToken }), { status: 200 }));
      vi.stubGlobal('fetch', fetcher);

      await fetchFrameworksPlaybackSession('pb-exp');
      // Still valid before exp - 60s
      clock.mockReturnValue(now + 119_000);
      await fetchFrameworksPlaybackSession('pb-exp');
      expect(fetcher).toHaveBeenCalledTimes(1);

      // Expired at exp - 60s
      clock.mockReturnValue(now + 120_000);
      await fetchFrameworksPlaybackSession('pb-exp');
      expect(fetcher).toHaveBeenCalledTimes(2);

      // Without exp claim, respects PLAYBACK_SOURCE_FRESH_MS
      clock.mockReturnValue(now + 120_000 + PLAYBACK_SOURCE_FRESH_MS - 1);
      await fetchFrameworksPlaybackSession('pb-exp');
      expect(fetcher).toHaveBeenCalledTimes(2);

      clock.mockReturnValue(now + 120_000 + PLAYBACK_SOURCE_FRESH_MS);
      await fetchFrameworksPlaybackSession('pb-exp');
      expect(fetcher).toHaveBeenCalledTimes(3);
    });

    it('disables caching in Node/SSR environments where window is undefined', async () => {
      vi.stubGlobal('window', undefined);
      const token = makeJwtWithPayload({ aud: 'fw-ssr' });
      const fetcher = vi.fn(
        async () => new Response(JSON.stringify({ token }), { status: 200 }),
      );
      vi.stubGlobal('fetch', fetcher);

      await fetchFrameworksPlaybackSession('pb-ssr');
      await fetchFrameworksPlaybackSession('pb-ssr');

      expect(fetcher).toHaveBeenCalledTimes(2);
    });
  });
});
