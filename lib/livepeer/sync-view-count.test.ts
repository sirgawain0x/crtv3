import { describe, expect, it, vi } from 'vitest';
import { syncStoredViewsCount } from './sync-view-count';

describe('syncStoredViewsCount', () => {
  it('does not update video_assets when merged view count equals stored', async () => {
    const updateEq = vi.fn();
    const supabase = {
      from: vi.fn((table: string) => {
        if (table !== 'video_assets') throw new Error(`unexpected table ${table}`);
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({ data: { views_count: 42 }, error: null }),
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
});