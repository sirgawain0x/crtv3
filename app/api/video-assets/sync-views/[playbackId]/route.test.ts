import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const mocks = vi.hoisted(() => ({
  checkBotIdDeep: vi.fn(async () => ({ isBot: false })),
  requirePlatformApiAccess: vi.fn(async () => ({ allowed: true as const })),
  rateLimit: vi.fn(async () => null as NextResponse | null),
}));

const mockFetchAllViews = vi.fn();
const mockSyncStoredViewsCount = vi.fn();
const mockGetStoredViewsCount = vi.fn();
const mockCreateServiceClient = vi.fn();

vi.mock('@/lib/middleware/botIdGuard', () => ({
  checkBotIdDeep: mocks.checkBotIdDeep,
}));

vi.mock('@/lib/middleware/platformApiAccess', () => ({
  requirePlatformApiAccess: (...args: unknown[]) =>
    mocks.requirePlatformApiAccess(...args),
}));

vi.mock('@/lib/middleware/rateLimit', () => ({
  rateLimiters: {
    standard: (...args: unknown[]) => mocks.rateLimit(...args),
  },
}));

vi.mock('@/app/api/livepeer/views', () => ({
  fetchAllViews: (...args: unknown[]) => mockFetchAllViews(...args),
}));

vi.mock('@/lib/livepeer/sync-view-count', () => ({
  syncStoredViewsCount: (...args: unknown[]) => mockSyncStoredViewsCount(...args),
  getStoredViewsCount: (...args: unknown[]) => mockGetStoredViewsCount(...args),
}));

vi.mock('@/lib/sdk/supabase/service', () => ({
  createServiceClient: () => mockCreateServiceClient(),
}));

vi.mock('@/lib/utils/logger', () => ({
  serverLogger: { error: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}));

import { GET, POST } from './route';

function syncViewsRequest(
  method: 'GET' | 'POST',
  body?: unknown,
  headers?: Record<string, string>,
) {
  return new NextRequest(
    'http://localhost/api/video-assets/sync-views/playback-1',
    {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    },
  );
}

function videoCardStyleGetRequest() {
  return syncViewsRequest('GET', undefined, {
    origin: 'http://localhost',
    'sec-fetch-site': 'same-origin',
  });
}

describe('sync-views route', () => {
  beforeEach(() => {
    mockCreateServiceClient.mockReturnValue({});
    mockFetchAllViews.mockResolvedValue({
      ok: true,
      metrics: {
        playbackId: 'playback-1',
        viewCount: 12,
        playtimeMins: 0,
        legacyViewCount: 5,
      },
    });
    mockSyncStoredViewsCount.mockResolvedValue({ viewCount: 17, updated: true });
    mockGetStoredViewsCount.mockResolvedValue(0);
    mocks.checkBotIdDeep.mockResolvedValue({ isBot: false });
    mocks.requirePlatformApiAccess.mockResolvedValue({ allowed: true });
    mocks.rateLimit.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('POST ignores spoofed viewCount in body and uses Livepeer metrics', async () => {
    const response = await POST(syncViewsRequest('POST', { viewCount: 1_000_000 }), {
      params: Promise.resolve({ playbackId: 'playback-1' }),
    });
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json).toEqual({
      success: true,
      playbackId: 'playback-1',
      viewCount: 17,
      livepeerSynced: true,
    });
    expect(mockFetchAllViews).toHaveBeenCalledWith('playback-1');
    expect(mockSyncStoredViewsCount).toHaveBeenCalledWith({}, 'playback-1', 17);
  });

  it('GET returns 403 when BotID marks the caller as a bot', async () => {
    mocks.checkBotIdDeep.mockResolvedValue({ isBot: true });

    const response = await GET(syncViewsRequest('GET'), {
      params: Promise.resolve({ playbackId: 'playback-1' }),
    });

    expect(response.status).toBe(403);
    expect(mockFetchAllViews).not.toHaveBeenCalled();
  });

  it('GET is blocked by the platform API gate', async () => {
    mocks.requirePlatformApiAccess.mockResolvedValue({
      allowed: false,
      response: NextResponse.json({ error: 'Payment required' }, { status: 402 }),
    });

    const response = await GET(syncViewsRequest('GET'), {
      params: Promise.resolve({ playbackId: 'playback-1' }),
    });

    expect(response.status).toBe(402);
    expect(mockFetchAllViews).not.toHaveBeenCalled();
  });

  it('GET is rate-limited via rateLimiters.standard', async () => {
    mocks.rateLimit.mockResolvedValue(
      NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
    );

    const response = await GET(syncViewsRequest('GET'), {
      params: Promise.resolve({ playbackId: 'playback-1' }),
    });

    expect(response.status).toBe(429);
    expect(mockFetchAllViews).not.toHaveBeenCalled();
  });

  it('allows a VideoCard-style same-origin GET through the guard', async () => {
    const response = await GET(videoCardStyleGetRequest(), {
      params: Promise.resolve({ playbackId: 'playback-1' }),
    });

    expect(response.status).toBe(200);
    expect(mocks.checkBotIdDeep).toHaveBeenCalled();
    expect(mockFetchAllViews).toHaveBeenCalledWith('playback-1');
  });

  it('GET syncs views when all guards pass', async () => {
    const response = await GET(syncViewsRequest('GET'), {
      params: Promise.resolve({ playbackId: 'playback-1' }),
    });
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json).toEqual({
      success: true,
      playbackId: 'playback-1',
      viewCount: 17,
      livepeerSynced: true,
    });
    expect(mocks.checkBotIdDeep).toHaveBeenCalled();
    expect(mocks.requirePlatformApiAccess).toHaveBeenCalledWith(
      expect.any(NextRequest),
      { resource: 'views.metrics' },
    );
    expect(mocks.rateLimit).toHaveBeenCalled();
  });

  it('returns stored view count when Livepeer auth fails', async () => {
    mockFetchAllViews.mockResolvedValue({
      ok: false,
      reason: 'upstream_error',
      status: 401,
    });
    mockGetStoredViewsCount.mockResolvedValue(42);

    const response = await GET(syncViewsRequest('GET'), {
      params: Promise.resolve({ playbackId: 'playback-1' }),
    });
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json).toMatchObject({
      success: true,
      playbackId: 'playback-1',
      viewCount: 42,
      livepeerSynced: false,
      code: 'LIVEPEER_VIEWS_UNAVAILABLE',
    });
  });

  it('does not write views_count when playback_id resolution is ambiguous', async () => {
    mockFetchAllViews.mockResolvedValue({
      ok: false,
      reason: 'ambiguous_playback_id',
    });
    mockGetStoredViewsCount.mockResolvedValue(55);

    const response = await GET(syncViewsRequest('GET'), {
      params: Promise.resolve({ playbackId: 'playback-1' }),
    });
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json).toEqual({
      success: true,
      playbackId: 'playback-1',
      viewCount: 55,
      livepeerSynced: false,
      code: 'AMBIGUOUS_PLAYBACK_ID',
    });
    expect(mockSyncStoredViewsCount).not.toHaveBeenCalled();
  });

  it('returns stored view count when Livepeer metrics are unavailable', async () => {
    mockFetchAllViews.mockResolvedValue({
      ok: false,
      reason: 'upstream_error',
      status: 500,
    });
    mockGetStoredViewsCount.mockResolvedValue(42);

    const response = await GET(syncViewsRequest('GET'), {
      params: Promise.resolve({ playbackId: 'playback-1' }),
    });
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json).toMatchObject({
      success: true,
      playbackId: 'playback-1',
      viewCount: 42,
      livepeerSynced: false,
      code: 'LIVEPEER_VIEWS_UNAVAILABLE',
    });
    expect(mockSyncStoredViewsCount).not.toHaveBeenCalled();
  });
});