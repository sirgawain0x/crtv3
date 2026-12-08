import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const {
  resolveAlias,
  graphqlRequest,
  videoAssetsResult,
  vodAccessResult,
  importsResult,
  streamsResult,
} = vi.hoisted(() => ({
  resolveAlias: vi.fn(),
  graphqlRequest: vi.fn(),
  videoAssetsResult: vi.fn(),
  vodAccessResult: vi.fn(),
  importsResult: vi.fn(),
  streamsResult: vi.fn(),
}));

function tableLookupChain(handler: (playbackId: string) => Promise<unknown>) {
  return {
    select: () => ({
      eq: (_col: string, playbackId: string) => ({
        order: () => ({
          maybeSingle: () => handler(playbackId),
        }),
        eq: () => ({
          order: () => ({
            maybeSingle: () => handler(playbackId),
          }),
        }),
      }),
    }),
  };
}

vi.mock('@/lib/sdk/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      if (table === 'video_assets') return tableLookupChain(videoAssetsResult);
      if (table === 'frameworks_vod_access') return tableLookupChain(vodAccessResult);
      if (table === 'frameworks_asset_imports') return tableLookupChain(importsResult);
      if (table === 'streams') return tableLookupChain(streamsResult);
      throw new Error(`Unexpected table ${table}`);
    },
  }),
}));

vi.mock('./playback-alias', () => ({
  resolveFrameworksPlaybackAlias: (...args: unknown[]) => resolveAlias(...args),
}));

vi.mock('../frameworks-graphql', () => ({
  frameworksGraphqlRequest: (...args: unknown[]) => graphqlRequest(...args),
}));

vi.mock('@/lib/utils/logger', () => ({
  serverLogger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { fetchFrameworksViewMetrics } from './vod-views';

describe('FrameWorks VOD and stream views fetcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('FRAMEWORKS_API_TOKEN', 'fw-token');
    vi.stubEnv('FRAMEWORKS_GRAPHQL_URL', 'https://bridge.frameworks.network/graphql');
    resolveAlias.mockImplementation(async (id: string) => id);
    videoAssetsResult.mockResolvedValue({ data: null, error: null });
    vodAccessResult.mockResolvedValue({ data: null, error: null });
    importsResult.mockResolvedValue({ data: null, error: null });
    streamsResult.mockResolvedValue({ data: null, error: null });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('returns not_configured without calling GraphQL or Livepeer when FrameWorks token is missing', async () => {
    vi.stubEnv('FRAMEWORKS_API_TOKEN', '');
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);

    const res = await fetchFrameworksViewMetrics('soORC6JjEknpRMw1');
    expect(res).toEqual({ ok: false, reason: 'not_configured', status: 503 });
    expect(graphqlRequest).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('merges vodRetention totalSessions and sessionQoeSummary sessionCount for VOD assets', async () => {
    resolveAlias.mockResolvedValue('canonical-pb');
    videoAssetsResult.mockResolvedValue({
      data: { asset_id: '202611241631464302d8bfdb5ddbae' },
      error: null,
    });
    graphqlRequest.mockResolvedValue({
      analytics: {
        health: {
          vodRetention: { totalSessions: 9 },
          sessionQoeSummary: { sessionCount: 14, playedHours: 1.5 },
        },
      },
    });

    const res = await fetchFrameworksViewMetrics('legacy-pb');
    expect(res).toEqual({
      ok: true,
      metrics: {
        playbackId: 'canonical-pb',
        viewCount: 14,
        playtimeMins: 90,
        legacyViewCount: 0,
      },
    });
    expect(graphqlRequest).toHaveBeenCalledWith(
      expect.stringContaining('vodRetention'),
      expect.objectContaining({
        artifactHash: '202611241631464302d8bfdb5ddbae',
        timeRange: expect.objectContaining({ start: '2020-01-01T00:00:00.000Z' }),
      }),
    );
  });

  it('retries without timeRange when GraphQL rejects the wide window', async () => {
    vodAccessResult.mockResolvedValue({
      data: { asset_id: 'artifact-hash-1' },
      error: null,
    });
    graphqlRequest
      .mockRejectedValueOnce(new Error('timeRange exceeds maximum window'))
      .mockResolvedValueOnce({
        analytics: {
          health: {
            vodRetention: { totalSessions: 5 },
            sessionQoeSummary: { sessionCount: 3, playedHours: 0.25 },
          },
        },
      });

    const res = await fetchFrameworksViewMetrics('pb-1');
    expect(graphqlRequest).toHaveBeenCalledTimes(2);
    expect(graphqlRequest.mock.calls[1][1]).toEqual({ artifactHash: 'artifact-hash-1' });
    expect(res).toEqual({
      ok: true,
      metrics: {
        playbackId: 'pb-1',
        viewCount: 5,
        playtimeMins: 15,
        legacyViewCount: 0,
      },
    });
  });

  it('falls back to frameworks_asset_imports when video_assets and vod_access have no row', async () => {
    importsResult.mockResolvedValue({
      data: { frameworks_asset_id: 'imported-hash-1' },
      error: null,
    });
    graphqlRequest.mockResolvedValue({
      analytics: {
        health: {
          vodRetention: { totalSessions: 7 },
          sessionQoeSummary: { sessionCount: 4, playedHours: 0.5 },
        },
      },
    });

    const res = await fetchFrameworksViewMetrics('pb-imported');
    expect(res).toEqual({
      ok: true,
      metrics: {
        playbackId: 'pb-imported',
        viewCount: 7,
        playtimeMins: 30,
        legacyViewCount: 0,
      },
    });
  });

  it('queries streamAnalyticsSummary for live stream playback IDs', async () => {
    streamsResult.mockResolvedValue({
      data: { stream_id: 'stream-uuid-1' },
      error: null,
    });
    graphqlRequest.mockResolvedValue({
      analytics: {
        usage: {
          streaming: {
            streamAnalyticsSummary: {
              rangeTotalViews: 22,
              rangeTotalSessions: 19,
              rangeViewerHours: 2.25,
            },
          },
        },
      },
    });

    const res = await fetchFrameworksViewMetrics('live-pb');
    expect(res).toEqual({
      ok: true,
      metrics: {
        playbackId: 'live-pb',
        viewCount: 22,
        playtimeMins: 135,
        legacyViewCount: 0,
      },
    });
  });

  it('returns upstream_error when GraphQL fails with a non-range error', async () => {
    videoAssetsResult.mockResolvedValue({
      data: { asset_id: 'artifact-hash-err' },
      error: null,
    });
    graphqlRequest.mockRejectedValue(new Error('permission denied'));

    const res = await fetchFrameworksViewMetrics('pb-err');
    expect(res).toEqual({ ok: false, reason: 'upstream_error' });
  });

  it('returns upstream_error (FRAMEWORKS_VIEWS_UNAVAILABLE) when video_assets lookup fails', async () => {
    videoAssetsResult.mockResolvedValue({
      data: null,
      error: { message: 'connection timeout' },
    });

    const res = await fetchFrameworksViewMetrics('pb-db-err');
    expect(res).toEqual({ ok: false, reason: 'upstream_error' });
    expect(graphqlRequest).not.toHaveBeenCalled();
  });

  it('returns upstream_error (FRAMEWORKS_VIEWS_UNAVAILABLE) when streams lookup fails', async () => {
    videoAssetsResult.mockResolvedValue({ data: null, error: null });
    vodAccessResult.mockResolvedValue({ data: null, error: null });
    importsResult.mockResolvedValue({ data: null, error: null });
    streamsResult.mockResolvedValue({
      data: null,
      error: { message: 'streams read failed' },
    });

    const res = await fetchFrameworksViewMetrics('live-pb-err');
    expect(res).toEqual({ ok: false, reason: 'upstream_error' });
    expect(graphqlRequest).not.toHaveBeenCalled();
  });

  it('prefers the canonical playback id when both canonical and legacy rows exist', async () => {
    resolveAlias.mockResolvedValue('canonical-pb');
    videoAssetsResult.mockImplementation(async (playbackId: string) => {
      if (playbackId === 'canonical-pb') {
        return { data: { asset_id: 'artifact-canonical' }, error: null };
      }
      if (playbackId === 'legacy-pb') {
        return { data: { asset_id: 'artifact-legacy' }, error: null };
      }
      return { data: null, error: null };
    });
    graphqlRequest.mockResolvedValue({
      analytics: {
        health: {
          vodRetention: { totalSessions: 3 },
          sessionQoeSummary: { sessionCount: 3, playedHours: 0 },
        },
      },
    });

    const res = await fetchFrameworksViewMetrics('legacy-pb');
    expect(res.ok).toBe(true);
    expect(graphqlRequest).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ artifactHash: 'artifact-canonical' }),
    );
    expect(videoAssetsResult).toHaveBeenCalledWith('canonical-pb');
    expect(videoAssetsResult).not.toHaveBeenCalledWith('legacy-pb');
  });

  it('does not retry without timeRange on rate-limit errors', async () => {
    videoAssetsResult.mockResolvedValue({
      data: { asset_id: 'artifact-hash-1' },
      error: null,
    });
    graphqlRequest.mockRejectedValueOnce(new Error('rate limit exceeded, try again later'));

    const res = await fetchFrameworksViewMetrics('pb-rate');
    expect(graphqlRequest).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ ok: false, reason: 'upstream_error' });
  });
});