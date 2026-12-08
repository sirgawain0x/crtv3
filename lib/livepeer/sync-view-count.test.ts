import { describe, expect, it, vi } from 'vitest';
import {
  AmbiguousPlaybackIdError,
  resolveStoredViewsLookup,
  syncStoredViewsCount,
} from './sync-view-count';

const MULTIPLE_ROWS_ERROR = {
  message: 'JSON object requested, multiple (or no) rows returned',
  code: 'PGRST116',
};

function mockSupabaseForSelect(
  handler: () => Promise<{ data: unknown[] | null; error: unknown }>,
) {
  return {
    from: vi.fn((table: string) => {
      if (table !== 'video_assets') throw new Error(`unexpected table ${table}`);
      return {
        select: () => ({
          eq: () => ({
            order: () => ({
              order: () => ({
                limit: () => handler(),
              }),
            }),
          }),
        }),
        update: () => ({
          eq: vi.fn(),
        }),
      };
    }),
  };
}

describe('resolveStoredViewsLookup', () => {
  it('returns found for a single video_assets row', async () => {
    const supabase = mockSupabaseForSelect(async () => ({
      data: [{ views_count: 42 }],
      error: null,
    }));

    await expect(
      resolveStoredViewsLookup(supabase as never, 'pb-single'),
    ).resolves.toEqual({
      status: 'found',
      playbackId: 'pb-single',
      viewsCount: 42,
    });
  });

  it('returns ambiguous when two rows share playback_id (not maybeSingle)', async () => {
    const supabase = mockSupabaseForSelect(async () => ({
      data: [{ views_count: 10 }, { views_count: 55 }],
      error: null,
    }));

    await expect(
      resolveStoredViewsLookup(supabase as never, 'dup-pb'),
    ).resolves.toEqual({
      status: 'ambiguous',
      playbackId: 'dup-pb',
    });
  });

  it('returns error when Supabase rejects the query', async () => {
    const supabase = mockSupabaseForSelect(async () => ({
      data: null,
      error: MULTIPLE_ROWS_ERROR,
    }));

    const result = await resolveStoredViewsLookup(
      supabase as never,
      'err-pb',
    );
    expect(result).toEqual({
      status: 'error',
      playbackId: 'err-pb',
      message: MULTIPLE_ROWS_ERROR.message,
    });
  });
});

describe('syncStoredViewsCount', () => {
  it('does not update video_assets when merged view count equals stored', async () => {
    const updateEq = vi.fn();
    const supabase = {
      from: vi.fn((table: string) => {
        if (table !== 'video_assets') throw new Error(`unexpected table ${table}`);
        return {
          select: () => ({
            eq: () => ({
              order: () => ({
                order: () => ({
                  limit: () =>
                    Promise.resolve({
                      data: [{ views_count: 42 }],
                      error: null,
                    }),
                }),
              }),
            }),
          }),
          update: () => ({
            eq: updateEq,
          }),
        };
      }),
    };

    const result = await syncStoredViewsCount(
      supabase as never,
      'victim-playback',
      0,
    );

    expect(result).toEqual({ viewCount: 42, updated: false });
    expect(updateEq).not.toHaveBeenCalled();
  });

  it('throws when duplicate playback_id rows make stored lookup ambiguous', async () => {
    const supabase = mockSupabaseForSelect(async () => ({
      data: [{ views_count: 1 }, { views_count: 99 }],
      error: null,
    }));

    await expect(
      syncStoredViewsCount(supabase as never, 'dup-pb', 5),
    ).rejects.toBeInstanceOf(AmbiguousPlaybackIdError);
  });
});