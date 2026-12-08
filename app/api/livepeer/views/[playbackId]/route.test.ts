import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mockFetchAllViews = vi.fn();
const mockGetStoredViewsCount = vi.fn();
const mockCreateServiceClient = vi.fn();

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
  getStoredViewsCount: (...args: unknown[]) => mockGetStoredViewsCount(...args),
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
    mockGetStoredViewsCount.mockResolvedValue(0);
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
    mockGetStoredViewsCount.mockResolvedValue(0);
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
    mockGetStoredViewsCount.mockResolvedValue(25);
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
    mockGetStoredViewsCount.mockResolvedValue(0);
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
});
