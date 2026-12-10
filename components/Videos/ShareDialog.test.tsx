// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { buildBlueskyShareUrl, buildFarcasterShareUrl, buildXShareUrl } from './ShareDialog';

const TEXT = 'Check out this video: All In Music Video';
const SHARE_URL = 'https://tv.creativeplatform.xyz/discover/abc123';

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe('buildXShareUrl', () => {
  it('embeds the share URL exactly once', () => {
    const url = buildXShareUrl(TEXT, SHARE_URL);
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe('https://twitter.com/intent/tweet');
    // The raw URL must not appear inside the text param, only as `url`.
    expect(parsed.searchParams.get('text')).toBe(TEXT);
    expect(parsed.searchParams.get('url')).toBe(SHARE_URL);
    expect(countOccurrences(decodeURIComponent(url), SHARE_URL)).toBe(1);
  });
});

describe('buildFarcasterShareUrl', () => {
  it('embeds the share URL exactly once', () => {
    const url = buildFarcasterShareUrl(TEXT, SHARE_URL);
    expect(countOccurrences(decodeURIComponent(url), SHARE_URL)).toBe(1);
  });
});

describe('buildBlueskyShareUrl', () => {
  it('embeds the share URL exactly once', () => {
    const url = buildBlueskyShareUrl(TEXT, SHARE_URL);
    expect(countOccurrences(decodeURIComponent(url), SHARE_URL)).toBe(1);
  });
});
