import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockExistingMaybeSingle,
  mockBindingLimit,
  mockInsertSingle,
  mockInsert,
} = vi.hoisted(() => ({
  mockExistingMaybeSingle: vi.fn(),
  mockBindingLimit: vi.fn(),
  mockInsertSingle: vi.fn(),
  mockInsert: vi.fn(),
}));

vi.mock('server-only', () => ({}));

vi.mock('@/lib/sdk/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      if (table !== 'video_assets') {
        throw new Error(`Unexpected table ${table}`);
      }
      return {
        select: (columns: string) => ({
          eq: () => {
            if (columns === '*') {
              return { maybeSingle: mockExistingMaybeSingle };
            }
            if (columns === 'id, asset_id') {
              return { limit: mockBindingLimit };
            }
            throw new Error(`Unexpected select columns ${columns}`);
          },
        }),
        insert: (payload: unknown) => {
          mockInsert(payload);
          return {
            select: () => ({
              single: mockInsertSingle,
            }),
          };
        },
      };
    },
  }),
}));

import {
  createClipVideoAsset,
  createLivestreamVideoAsset,
} from './server-catalog';
import * as videoAssetsActions from '@/services/video-assets';

const clipParams = {
  assetId: 'clip-asset-1',
  playbackId: 'clip-pb-1',
  parentPlaybackId: 'stream-pb-1',
  clipStartMs: 1_000,
  clipEndMs: 6_000,
  clipperAddress: '0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa',
};

const livestreamParams = {
  assetId: 'rec-asset-1',
  playbackId: 'rec-pb-1',
  creatorId: '0xBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBb',
  parentPlaybackId: 'stream-pb-1',
};

describe('server-only video asset catalog writers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('VIDEO_PROVIDER', 'livepeer');
    mockExistingMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockBindingLimit.mockResolvedValue({ data: [], error: null });
    mockInsertSingle.mockResolvedValue({ data: { id: 1 }, error: null });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('does not expose clip or livestream catalog writers from the public "use server" module', () => {
    expect('createClipVideoAsset' in videoAssetsActions).toBe(false);
    expect('createLivestreamVideoAsset' in videoAssetsActions).toBe(false);
  });

  it('rejects createClipVideoAsset when VIDEO_PROVIDER=frameworks', async () => {
    vi.stubEnv('VIDEO_PROVIDER', 'frameworks');
    await expect(createClipVideoAsset(clipParams)).rejects.toThrow(
      'FrameWorks clips must be registered through protected clip authority',
    );
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('rejects createClipVideoAsset when playbackId is already bound to a different asset', async () => {
    mockBindingLimit.mockResolvedValue({
      data: [{ id: 99, asset_id: 'victim-asset-id' }],
      error: null,
    });

    await expect(createClipVideoAsset(clipParams)).rejects.toThrow(
      'Playback ID is already bound to a different asset',
    );
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('rejects createLivestreamVideoAsset when playbackId is already bound to a different asset', async () => {
    mockBindingLimit.mockResolvedValue({
      data: [{ id: 42, asset_id: 'other-asset-id' }],
      error: null,
    });

    await expect(createLivestreamVideoAsset(livestreamParams)).rejects.toThrow(
      'Playback ID is already bound to a different asset',
    );
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('returns idempotently when matching asset_id already exists and inserts when unbound in livepeer mode', async () => {
    mockExistingMaybeSingle.mockResolvedValueOnce({
      data: { id: 7, asset_id: 'clip-asset-1', playback_id: 'clip-pb-1' },
      error: null,
    });

    await expect(createClipVideoAsset(clipParams)).resolves.toEqual({
      id: 7,
      asset_id: 'clip-asset-1',
      playback_id: 'clip-pb-1',
    });
    expect(mockInsert).not.toHaveBeenCalled();

    mockExistingMaybeSingle.mockResolvedValueOnce({ data: null, error: null });
    await expect(createClipVideoAsset(clipParams)).resolves.toEqual({ id: 1 });
    expect(mockInsert).toHaveBeenCalledTimes(1);
  });
});
