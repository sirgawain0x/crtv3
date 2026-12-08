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

type LookupChainState = { limit: number; orders: string[] };

function tableLookupLimitedChain(
  handler: (playbackId: string, state: LookupChainState) => Promise<unknown>,
) {
  const buildChain = (playbackId: string) => {
    const state: LookupChainState = { limit: 0, orders: [] };
    const chain = {
      order: (col: string, opts?: { ascending?: boolean }) => {
        state.orders.push(`${col}:${opts?.ascending ?? true}`);
        return chain;
      },
      limit: (n: number) => {
        state.limit = n;
        return handler(playbackId, state);
      },
    };
    return chain;
  };

  return {
    select: () => ({
      eq: (_col: string, playbackId: string) => buildChain(playbackId),
    }),
  };
}

function tableLookupMaybeSingleChain(
  handler: (playbackId: string, state: LookupChainState) => Promise<unknown>,
) {
  const buildChain = (playbackId: string) => {
    const state: LookupChainState = { limit: 0, orders: [] };
    const chain = {
      order: (col: string, opts?: { ascending?: boolean }) => {
        state.orders.push(`${col}:${opts?.ascending ?? true}`);
        return chain;
      },
      maybeSingle: () => handler(playbackId, state),
    };
    return chain;
  };

  return {
    select: () => ({
      eq: (_col: string, playbackId: string) => ({
        ...buildChain(playbackId),
        eq: () => buildChain(playbackId),
      }),
    }),
  };
}

vi.mock('@/lib/sdk/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      if (table === 'video_assets') {
        return tableLookupLimitedChain(videoAssetsResult);
      }
      if (table === 'frameworks_vod_access') {
        return tableLookupMaybeSingleChain(vodAccessResult);
      }
      if (table === 'frameworks_asset_imports') {
        return tableLookupMaybeSingleChain(importsResult);
      }
      if (table === 'streams') return tableLookupLimitedChain(streamsResult);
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
    videoAssetsResult.mockResolvedValue({ data: [], error: null });
    vodAccessResult.mockResolvedValue({ data: null, error: null });
    importsResult.mockResolvedValue({ data: null, error: null });
    streamsResult.mockResolvedValue({ data: [], error: null });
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
      data: [{ asset_id: '202611241631464302d8bfdb5ddbae' }],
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
      data: [{ stream_id: 'stream-uuid-1' }],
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
      data: [{ asset_id: 'artifact-hash-err' }],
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
    videoAssetsResult.mockResolvedValue({ data: [], error: null });
    vodAccessResult.mockResolvedValue({ data: null, error: null });
    importsResult.mockResolvedValue({ data: null, error: null });
    streamsResult.mockResolvedValue({
      data: [],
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
        return { data: [{ asset_id: 'artifact-canonical' }], error: null };
      }
      if (playbackId === 'legacy-pb') {
        return { data: [{ asset_id: 'artifact-legacy' }], error: null };
      }
      return { data: [], error: null };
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
    expect(videoAssetsResult).toHaveBeenCalledWith(
      'canonical-pb',
      expect.objectContaining({ limit: 2 }),
    );
    expect(videoAssetsResult).not.toHaveBeenCalledWith(
      'legacy-pb',
      expect.anything(),
    );
  });

  it('does not retry without timeRange on rate-limit errors', async () => {
    videoAssetsResult.mockResolvedValue({
      data: [{ asset_id: 'artifact-hash-1' }],
      error: null,
    });
    graphqlRequest.mockRejectedValueOnce(new Error('rate limit exceeded, try again later'));

    const res = await fetchFrameworksViewMetrics('pb-rate');
    expect(graphqlRequest).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ ok: false, reason: 'upstream_error' });
  });

  it('resolves a single video_assets row for playback_id', async () => {
    videoAssetsResult.mockImplementation(async (_playbackId, state) => {
      expect(state.limit).toBe(2);
      expect(state.orders).toEqual(['created_at:false', 'id:false']);
      return { data: [{ asset_id: 'only-vod-artifact' }], error: null };
    });
    graphqlRequest.mockResolvedValue({
      analytics: {
        health: {
          vodRetention: { totalSessions: 2 },
          sessionQoeSummary: { sessionCount: 2, playedHours: 0 },
        },
      },
    });

    const res = await fetchFrameworksViewMetrics('single-vod-pb');
    expect(res.ok).toBe(true);
    expect(graphqlRequest).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ artifactHash: 'only-vod-artifact' }),
    );
  });

  it('resolves identical duplicate video_assets rows to one artifact hash', async () => {
    videoAssetsResult.mockResolvedValue({
      data: [
        { asset_id: 'shared-artifact' },
        { asset_id: 'shared-artifact' },
      ],
      error: null,
    });
    graphqlRequest.mockResolvedValue({
      analytics: {
        health: {
          vodRetention: { totalSessions: 1 },
          sessionQoeSummary: { sessionCount: 1, playedHours: 0 },
        },
      },
    });

    const res = await fetchFrameworksViewMetrics('dup-identical-vod');
    expect(res.ok).toBe(true);
    expect(graphqlRequest).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ artifactHash: 'shared-artifact' }),
    );
  });

  it('stops resolution when duplicate video_assets rows disagree on asset_id', async () => {
    resolveAlias.mockResolvedValue('canonical-conflict');
    videoAssetsResult.mockImplementation(async (playbackId: string) => {
      if (playbackId === 'canonical-conflict') {
        return {
          data: [
            { asset_id: 'poison-artifact' },
            { asset_id: 'victim-artifact' },
          ],
          error: null,
        };
      }
      return {
        data: [{ asset_id: 'legacy-only-artifact' }],
        error: null,
      };
    });

    const res = await fetchFrameworksViewMetrics('legacy-conflict');
    expect(res).toEqual({ ok: false, reason: 'ambiguous_playback_id' });
    expect(graphqlRequest).not.toHaveBeenCalled();
    expect(videoAssetsResult).toHaveBeenCalledTimes(1);
    expect(videoAssetsResult).toHaveBeenCalledWith(
      'canonical-conflict',
      expect.objectContaining({ limit: 2 }),
    );
    expect(vodAccessResult).not.toHaveBeenCalled();
    expect(importsResult).not.toHaveBeenCalled();
    expect(streamsResult).not.toHaveBeenCalled();
  });

  it('resolves identical duplicate streams rows to one stream id', async () => {
    streamsResult.mockResolvedValue({
      data: [
        { stream_id: 'shared-stream' },
        { stream_id: 'shared-stream' },
      ],
      error: null,
    });
    graphqlRequest.mockResolvedValue({
      analytics: {
        usage: {
          streaming: {
            streamAnalyticsSummary: {
              rangeTotalViews: 5,
              rangeTotalSessions: 5,
              rangeViewerHours: 0.1,
            },
          },
        },
      },
    });

    const res = await fetchFrameworksViewMetrics('dup-identical-live');
    expect(res.ok).toBe(true);
    expect(graphqlRequest).toHaveBeenCalledWith(
      expect.stringContaining('streamAnalyticsSummary'),
      expect.objectContaining({ streamId: 'shared-stream' }),
    );
  });

  it('stops resolution when duplicate streams rows disagree on stream_id', async () => {
    streamsResult.mockResolvedValue({
      data: [
        { stream_id: 'stream-a' },
        { stream_id: 'stream-b' },
      ],
      error: null,
    });

    const res = await fetchFrameworksViewMetrics('conflict-live-pb');
    expect(res).toEqual({ ok: false, reason: 'ambiguous_playback_id' });
    expect(graphqlRequest).not.toHaveBeenCalled();
  });
});