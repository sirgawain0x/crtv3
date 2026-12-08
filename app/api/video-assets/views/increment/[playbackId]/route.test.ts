import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mockRpc = vi.fn();
const mockCreateServiceClient = vi.fn();
const mockResolveAlias = vi.fn();

vi.mock('@/lib/middleware/rateLimit', () => ({
  rateLimiters: {
    viewIncrement: vi.fn(async () => null),
  },
}));

vi.mock('@/lib/sdk/supabase/service', () => ({
  createServiceClient: () => mockCreateServiceClient(),
}));

vi.mock('@/lib/video-provider/config', () => ({
  resolveVideoProviderId: vi.fn(() => 'frameworks'),
}));

vi.mock('@/lib/video-provider/frameworks/playback-alias', () => ({
  resolveFrameworksPlaybackAlias: (...args: unknown[]) => mockResolveAlias(...args),
}));

vi.mock('@/lib/utils/logger', () => ({
  serverLogger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

import { POST } from './route';

describe('POST /api/video-assets/views/increment/[playbackId]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRpc.mockReset();
    mockCreateServiceClient.mockReturnValue({ rpc: mockRpc });
    mockResolveAlias.mockResolvedValue('canonical-playback');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns 500 when alias increment_video_views RPC fails', async () => {
    mockRpc
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'RPC failure' } });

    const request = new NextRequest(
      'http://localhost/api/video-assets/views/increment/legacy-playback',
      { method: 'POST' },
    );

    const response = await POST(request, {
      params: Promise.resolve({ playbackId: 'legacy-playback' }),
    });
    const json = await response.json();

    expect(response.status).toBe(500);
    expect(json.code).toBe('DATABASE_ERROR');
    expect(mockRpc).toHaveBeenCalledTimes(2);
    expect(mockRpc.mock.calls[1][0]).toBe('increment_video_views');
    expect(mockRpc.mock.calls[1][1]).toEqual({ p_playback_id: 'canonical-playback' });
  });
});