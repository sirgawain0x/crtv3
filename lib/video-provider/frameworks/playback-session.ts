import { PlaybackAuthorizationError } from '@/lib/hooks/livepeer/useDetailPlaybackSources';

export type FrameworksPlaybackSession = {
  contentId: string;
  viewerJwt: string;
};

export type FetchFrameworksPlaybackSessionOptions = {
  signal?: AbortSignal;
  authHeaders?: Record<string, string>;
  companionAddress?: string;
};

export function isFrameworksPlaybackUrl(url?: string | null): boolean {
  if (!url || !url.trim()) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'frameworks.network' || host.endsWith('.frameworks.network');
  } catch {
    return false;
  }
}

function decodeBase64UrlSegment(segment: string): string | null {
  try {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');

    if (typeof atob === 'function') {
      const binary = atob(padded);
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    }

    return Buffer.from(padded, 'base64').toString('utf8');
  } catch {
    return null;
  }
}

/**
 * Extract the canonical FrameWorks playback ID (`aud` claim) from a signed viewer JWT without
 * verifying its signature in the browser (the Gateway/Edge validates the ES256 signature).
 */
export function decodeFrameworksJwtAudience(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) {
    return null;
  }

  const json = decodeBase64UrlSegment(parts[1]);
  if (!json) {
    return null;
  }

  try {
    const payload = JSON.parse(json) as { aud?: unknown };
    if (typeof payload.aud === 'string' && payload.aud.trim()) {
      return payload.aud.trim();
    }
    return null;
  } catch {
    return null;
  }
}

async function requestSignJwtEndpoint(
  endpoint: string,
  playbackId: string,
  opts?: FetchFrameworksPlaybackSessionOptions,
): Promise<Response> {
  return fetch(endpoint, {
    method: 'POST',
    signal: opts?.signal,
    headers: {
      'Content-Type': 'application/json',
      ...opts?.authHeaders,
    },
    body: JSON.stringify({
      playbackId,
      ...(opts?.companionAddress ? { companionAddress: opts.companionAddress } : {}),
    }),
  });
}

/**
 * Authorize playback via Creative TV's existing server-side gate and obtain a scoped ES256 viewer
 * JWT plus the canonical FrameWorks `contentId` for `@livepeer-frameworks/player-react`.
 */
export async function fetchFrameworksPlaybackSession(
  playbackId: string,
  opts?: FetchFrameworksPlaybackSessionOptions,
): Promise<FrameworksPlaybackSession> {
  let response = await requestSignJwtEndpoint('/api/internal/sign-jwt', playbackId, opts);

  if (response.status === 404) {
    response = await requestSignJwtEndpoint('/api/livepeer/sign-jwt', playbackId, opts);
  }

  if (response.status === 401 || response.status === 403) {
    throw new PlaybackAuthorizationError(response.status);
  }

  if (!response.ok) {
    throw new Error(`Playback authorization unavailable (${response.status})`);
  }

  const data = (await response.json()) as { token?: unknown };
  if (typeof data?.token !== 'string' || !data.token.trim()) {
    throw new Error('Playback authorization token missing');
  }

  const viewerJwt = data.token;
  return {
    contentId: decodeFrameworksJwtAudience(viewerJwt) ?? playbackId,
    viewerJwt,
  };
}
