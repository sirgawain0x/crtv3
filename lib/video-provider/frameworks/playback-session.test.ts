import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlaybackAuthorizationError } from '@/lib/hooks/livepeer/useDetailPlaybackSources';
import {
  decodeFrameworksJwtAudience,
  fetchFrameworksPlaybackSession,
  isFrameworksPlaybackUrl,
} from './playback-session';

function makeJwtWithPayload(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.signature`;
}

afterEach(() => {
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
});
