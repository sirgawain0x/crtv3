import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mockFetchAllViews = vi.fn();
const mockResolveStoredViewsLookup = vi.fn();
const mockCreateServiceClient = vi.fn();

const MULTIPLE_ROWS_ERROR = {
  message: 'JSON object requested, multiple (or no) rows returned',
  code: 'PGRST116',
};

vi.mock('@/lib/middleware/platformApiAccess', () => ({
  requirePlatformApiAccess: vi.fn(async () => ({ allowed: true })),
  platformApiOptionsResponse: vi.fn(() => new Response(null, { status: 204 })),
}));

vi.mock('@/lib/payments/payment-response', () => ({
  withPlatformApiPaymentHeaders: (response: Response) => response,
}));

vi.mock('@/app/api/livepeer/views', () => ({
  fetchAllViews: (...args: unknown[]) => mockFetchAllViews(...args),
}));

vi.mock('@/lib/livepeer/sync-view-count', () => ({
  resolveStoredViewsLookup: (...args: unknown[]) =>
    mockResolveStoredViewsLookup(...args),
}));

vi.mock('@/lib/sdk/supabase/service', () => ({
  createServiceClient: () => mockCreateServiceClient(),
}));

vi.mock('@/lib/utils/logger', () => ({
  serverLogger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { GET } from './route';

describe('GET /api/livepeer/views/[playbackId]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateServiceClient.mockReturnValue({});
    mockResolveStoredViewsLookup.mockResolvedValue({
      status: 'not_found',
      playbackId: 'pb-1',
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns 200 (never 503 LIVEPEER_NOT_CONFIGURED) in frameworks mode even when unconfigured or zero views', async () => {
    vi.stubEnv('VIDEO_PROVIDER', 'frameworks');
    mockFetchAllViews.mockResolvedValue({
      ok: false,
      reason: 'not_configured',
      status: 503,
    });

    const response = await GET(
      new NextRequest('https://staging.tv.creativeplatform.xyz/api/livepeer/views/pb-1'),
      { params: Promise.resolve({ playbackId: 'pb-1' }) },
    );
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json).toEqual({
      success: true,
      source: 'database',
      playbackId: 'pb-1',
      totalViews: 0,
      viewCount: 0,
      playtimeMins: 0,
      legacyViewCount: 0,
      livepeerAvailable: false,
    });
  });

  it('returns frameworks source when FrameWorks view metrics exceed stored DB count', async () => {
    vi.stubEnv('VIDEO_PROVIDER', 'frameworks');
    mockResolveStoredViewsLookup.mockResolvedValue({
      status: 'not_found',
      playbackId: 'pb-1',
    });
    mockFetchAllViews.mockResolvedValue({
      ok: true,
      metrics: {
        playbackId: 'pb-1',
        viewCount: 12,
        playtimeMins: 45,
        legacyViewCount: 0,
      },
    });

    const response = await GET(
      new NextRequest('https://staging.tv.creativeplatform.xyz/api/livepeer/views/pb-1'),
      { params: Promise.resolve({ playbackId: 'pb-1' }) },
    );
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json).toEqual({
      success: true,
      source: 'frameworks',
      playbackId: 'pb-1',
      totalViews: 12,
      viewCount: 12,
      playtimeMins: 45,
      legacyViewCount: 0,
      livepeerAvailable: true,
    });
  });

  it('merges max(db, frameworks) and reports source=merged when counts differ', async () => {
    vi.stubEnv('VIDEO_PROVIDER', 'frameworks');
    mockResolveStoredViewsLookup.mockResolvedValue({
      status: 'found',
      playbackId: 'pb-1',
      viewsCount: 25,
    });
    mockFetchAllViews.mockResolvedValue({
      ok: true,
      metrics: {
        playbackId: 'pb-1',
        viewCount: 10,
        playtimeMins: 18,
        legacyViewCount: 0,
      },
    });

    const response = await GET(
      new NextRequest('https://staging.tv.creativeplatform.xyz/api/livepeer/views/pb-1'),
      { params: Promise.resolve({ playbackId: 'pb-1' }) },
    );
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json).toEqual({
      success: true,
      source: 'merged',
      playbackId: 'pb-1',
      totalViews: 25,
      viewCount: 25,
      playtimeMins: 18,
      legacyViewCount: 0,
      livepeerAvailable: true,
    });
  });

  it('keeps 503 LIVEPEER_NOT_CONFIGURED in livepeer mode when unconfigured and DB views are 0', async () => {
    vi.stubEnv('VIDEO_PROVIDER', 'livepeer');
    mockResolveStoredViewsLookup.mockResolvedValue({
      status: 'not_found',
      playbackId: 'pb-1',
    });
    mockFetchAllViews.mockResolvedValue({
      ok: false,
      reason: 'not_configured',
    });

    const response = await GET(
      new NextRequest('http://localhost/api/livepeer/views/pb-1'),
      { params: Promise.resolve({ playbackId: 'pb-1' }) },
    );
    const json = await response.json();

    expect(response.status).toBe(503);
    expect(json.code).toBe('LIVEPEER_NOT_CONFIGURED');
  });

  it('returns ambiguous playback without reporting zero views when duplicates exist', async () => {
    vi.stubEnv('VIDEO_PROVIDER', 'frameworks');
    mockResolveStoredViewsLookup.mockResolvedValue({
      status: 'ambiguous',
      playbackId: 'dup-pb',
    });

    const response = await GET(
      new NextRequest('http://localhost/api/livepeer/views/dup-pb'),
      { params: Promise.resolve({ playbackId: 'dup-pb' }) },
    );
    const json = await response.json();

    expect(response.status).toBe(409);
    expect(json).toEqual({
      success: false,
      playbackId: 'dup-pb',
      viewCount: null,
      ambiguousPlaybackId: true,
      code: 'AMBIGUOUS_PLAYBACK_ID',
    });
    expect(mockFetchAllViews).not.toHaveBeenCalled();
  });

  it('returns 503 when stored views lookup errors', async () => {
    mockResolveStoredViewsLookup.mockResolvedValue({
      status: 'error',
      playbackId: 'err-pb',
      message: MULTIPLE_ROWS_ERROR.message,
    });

    const response = await GET(
      new NextRequest('http://localhost/api/livepeer/views/err-pb'),
      { params: Promise.resolve({ playbackId: 'err-pb' }) },
    );
    const json = await response.json();

    expect(response.status).toBe(503);
    expect(json).toMatchObject({
      success: false,
      code: 'DATABASE_ERROR',
      playbackId: 'err-pb',
    });
    expect(mockFetchAllViews).not.toHaveBeenCalled();
  });

  it('returns null view count when FrameWorks metrics lookup is ambiguous and no stored row', async () => {
    vi.stubEnv('VIDEO_PROVIDER', 'frameworks');
    mockFetchAllViews.mockResolvedValue({
      ok: false,
      reason: 'ambiguous_playback_id',
    });
    mockResolveStoredViewsLookup.mockResolvedValue({
      status: 'not_found',
      playbackId: 'pb-1',
    });

    const response = await GET(
      new NextRequest('http://localhost/api/livepeer/views/pb-1'),
      { params: Promise.resolve({ playbackId: 'pb-1' }) },
    );
    const json = await response.json();

    expect(response.status).toBe(409);
    expect(json).toEqual({
      success: false,
      playbackId: 'pb-1',
      viewCount: null,
      ambiguousPlaybackId: true,
      code: 'AMBIGUOUS_PLAYBACK_ID',
    });
  });

  it('returns stored view count when metrics lookup is ambiguous but stored row is unique', async () => {
    vi.stubEnv('VIDEO_PROVIDER', 'frameworks');
    mockFetchAllViews.mockResolvedValue({
      ok: false,
      reason: 'ambiguous_playback_id',
    });
    mockResolveStoredViewsLookup.mockResolvedValue({
      status: 'found',
      playbackId: 'pb-1',
      viewsCount: 88,
    });

    const response = await GET(
      new NextRequest('http://localhost/api/livepeer/views/pb-1'),
      { params: Promise.resolve({ playbackId: 'pb-1' }) },
    );
    const json = await response.json();

    expect(response.status).toBe(409);
    expect(json).toEqual({
      success: false,
      playbackId: 'pb-1',
      viewCount: 88,
      ambiguousPlaybackId: true,
      code: 'AMBIGUOUS_PLAYBACK_ID',
    });
    expect(mockFetchAllViews).toHaveBeenCalled();
  });
});
