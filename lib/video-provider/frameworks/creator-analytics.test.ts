import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGraphqlRequest } = vi.hoisted(() => ({
  mockGraphqlRequest: vi.fn(),
}));

vi.mock('../frameworks-graphql', () => ({
  frameworksGraphqlRequest: (...args: unknown[]) => mockGraphqlRequest(...args),
}));

vi.mock('@/lib/utils/logger', () => ({
  serverLogger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { fetchCreatorFrameworksMetrics } from './creator-analytics';
import type { CreatorDbVideo } from '@/lib/livepeer/creator-analytics';

const FROM = new Date('2026-11-08T00:00:00.000Z');
const TO = new Date('2026-12-08T00:00:00.000Z');

const sampleVideos: CreatorDbVideo[] = [
  {
    playback_id: 'pb-1',
    title: 'First Video',
    thumbnail_url: null,
    views_count: 1,
    likes_count: 0,
    asset_id: 'hash-1',
  },
  {
    playback_id: 'pb-2',
    title: 'Second Video',
    thumbnail_url: null,
    views_count: 0,
    likes_count: 2,
    asset_id: 'hash-2',
  },
  {
    playback_id: 'pb-no-asset',
    title: 'Missing Asset',
    thumbnail_url: null,
    views_count: 0,
    likes_count: 0,
    asset_id: null,
  },
];

describe('FrameWorks creator analytics fetcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('FRAMEWORKS_API_TOKEN', 'fw-token');
    vi.stubEnv('FRAMEWORKS_GRAPHQL_URL', 'https://bridge.frameworks.network/graphql');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('returns unavailable without calling GraphQL or Livepeer when FrameWorks is unconfigured', async () => {
    vi.stubEnv('FRAMEWORKS_API_TOKEN', '');
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);

    const res = await fetchCreatorFrameworksMetrics({
      videos: sampleVideos,
      from: FROM,
      to: TO,
    });

    expect(res.available).toBe(false);
    expect(res.byPlayback.size).toBe(0);
    expect(res.timeseries).toEqual([]);
    expect(mockGraphqlRequest).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('batches valid artifacts into aliased GraphQL queries and aggregates views, watch time, and timeseries', async () => {
    mockGraphqlRequest.mockResolvedValue({
      analytics: {
        health: {
          r0: { totalSessions: 8 },
          q0: { sessionCount: 11, playedHours: 1.5 },
          t0: [
            { timestamp: '2026-12-06T00:00:00.000Z', sessionCount: 5, playedHours: 0.5 },
            { timestamp: '2026-12-07T00:00:00.000Z', sessionCount: 6, playedHours: 1.0 },
          ],
          r1: { totalSessions: 4 },
          q1: { sessionCount: 2, playedHours: 0.25 },
          t1: [
            { timestamp: '2026-12-06T00:00:00.000Z', sessionCount: 3, playedHours: 0.25 },
          ],
        },
      },
    });

    const res = await fetchCreatorFrameworksMetrics({
      videos: sampleVideos,
      from: FROM,
      to: TO,
      timeStep: 'day',
    });

    expect(res.available).toBe(true);
    expect(mockGraphqlRequest).toHaveBeenCalledTimes(1);
    expect(mockGraphqlRequest).toHaveBeenCalledWith(
      expect.stringContaining('r0: vodRetention'),
      expect.objectContaining({
        h0: 'hash-1',
        h1: 'hash-2',
        interval: '1d',
        timeRange: { start: FROM.toISOString(), end: TO.toISOString() },
      }),
    );

    expect(res.byPlayback.get('pb-1')).toEqual({ viewCount: 11, playtimeMins: 90 });
    expect(res.byPlayback.get('pb-2')).toEqual({ viewCount: 4, playtimeMins: 15 });
    expect(res.byPlayback.has('pb-no-asset')).toBe(false);

    expect(res.timeseries).toEqual([
      {
        timestamp: Date.parse('2026-12-06T00:00:00.000Z'),
        viewCount: 8,
        playtimeMins: 45,
      },
      {
        timestamp: Date.parse('2026-12-07T00:00:00.000Z'),
        viewCount: 6,
        playtimeMins: 60,
      },
    ]);
  });

  it('maps hourly timeStep to 1h and degrades softly when GraphQL errors', async () => {
    mockGraphqlRequest.mockRejectedValue(new Error('permission denied'));

    const res = await fetchCreatorFrameworksMetrics({
      videos: sampleVideos.slice(0, 1),
      from: FROM,
      to: TO,
      timeStep: 'hour',
    });

    expect(mockGraphqlRequest).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ interval: '1h' }),
    );
    expect(res.available).toBe(false);
    expect(res.byPlayback.size).toBe(0);
    expect(res.timeseries).toEqual([]);
  });
});
