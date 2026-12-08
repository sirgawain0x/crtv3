import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockExistingMaybeSingle,
  mockConflictLimit,
  mockInsertSingle,
  mockInsert,
  mockConflictSelectMaybeSingle,
} = vi.hoisted(() => ({
  mockExistingMaybeSingle: vi.fn(),
  mockConflictLimit: vi.fn(),
  mockInsertSingle: vi.fn(),
  mockInsert: vi.fn(),
  mockConflictSelectMaybeSingle: vi.fn(),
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
          eq: (col: string) => {
            if (columns === '*' || columns === 'asset_id') {
              if (col === 'asset_id') {
                return { maybeSingle: mockConflictSelectMaybeSingle };
              }
              if (col === 'playback_id') {
                return { limit: mockConflictLimit };
              }
              return { maybeSingle: mockExistingMaybeSingle };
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
import { PlaybackIdBindingConflictError } from '@/lib/video-assets/catalog-errors';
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
    mockConflictSelectMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockExistingMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockConflictLimit.mockResolvedValue({ data: [], error: null });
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

  it('rejects insert when pre-check finds playback_id bound to another asset', async () => {
    mockConflictSelectMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockConflictLimit.mockResolvedValue({
      data: [{ asset_id: 'other-asset-id' }],
      error: null,
    });

    await expect(createClipVideoAsset(clipParams)).rejects.toBeInstanceOf(
      PlaybackIdBindingConflictError,
    );
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('maps concurrent playback_id unique violations to PlaybackIdBindingConflictError', async () => {
    mockInsertSingle.mockResolvedValue({
      data: null,
      error: { code: '23505', message: 'duplicate key value violates unique constraint "video_assets_playback_id_key"' },
    });
    mockConflictSelectMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockConflictLimit
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({
        data: [{ id: 99, asset_id: 'other-asset-id', playback_id: 'clip-pb-1' }],
        error: null,
      });

    await expect(createClipVideoAsset(clipParams)).rejects.toBeInstanceOf(
      PlaybackIdBindingConflictError,
    );
    expect(mockInsert).toHaveBeenCalledTimes(1);
  });

  it('returns existing row on same-asset playback_id 23505 after conflict lookup', async () => {
    mockInsertSingle.mockResolvedValue({
      data: null,
      error: { code: '23505', message: 'duplicate key' },
    });
    mockConflictSelectMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockConflictLimit
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({
        data: [{ id: 3, asset_id: 'clip-asset-1', playback_id: 'clip-pb-1' }],
        error: null,
      });

    await expect(createClipVideoAsset(clipParams)).resolves.toEqual({
      id: 3,
      asset_id: 'clip-asset-1',
      playback_id: 'clip-pb-1',
    });
  });

  it('returns idempotently when matching asset_id already exists and inserts when unbound in livepeer mode', async () => {
    mockConflictSelectMaybeSingle.mockResolvedValueOnce({
      data: { id: 7, asset_id: 'clip-asset-1', playback_id: 'clip-pb-1' },
      error: null,
    });

    await expect(createClipVideoAsset(clipParams)).resolves.toEqual({
      id: 7,
      asset_id: 'clip-asset-1',
      playback_id: 'clip-pb-1',
    });
    expect(mockInsert).not.toHaveBeenCalled();

    mockConflictSelectMaybeSingle.mockResolvedValueOnce({ data: null, error: null });
    mockConflictLimit.mockResolvedValueOnce({ data: [], error: null });
    await expect(createClipVideoAsset(clipParams)).resolves.toEqual({ id: 1 });
    expect(mockInsert).toHaveBeenCalledTimes(1);
  });

  it('idempotently recovers concurrent insert for the same asset_id after 23505', async () => {
    mockInsertSingle.mockResolvedValue({
      data: null,
      error: { code: '23505', message: 'duplicate key' },
    });
    mockConflictSelectMaybeSingle.mockResolvedValue({
      data: { id: 9, asset_id: 'clip-asset-1', playback_id: 'clip-pb-1' },
      error: null,
    });
    mockConflictLimit.mockResolvedValue({ data: [], error: null });

    await expect(createClipVideoAsset(clipParams)).resolves.toEqual({
      id: 9,
      asset_id: 'clip-asset-1',
      playback_id: 'clip-pb-1',
    });
  });

  it('maps livestream insert playback conflicts to PlaybackIdBindingConflictError', async () => {
    mockInsertSingle.mockResolvedValue({
      data: null,
      error: { code: '23505', message: 'duplicate key' },
    });
    mockConflictSelectMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockConflictLimit
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({
        data: [{ id: 99, asset_id: 'other-asset-id', playback_id: 'rec-pb-1' }],
        error: null,
      });

    await expect(createLivestreamVideoAsset(livestreamParams)).rejects.toBeInstanceOf(
      PlaybackIdBindingConflictError,
    );
  });
});