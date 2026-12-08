import type { SupabaseClient } from '@supabase/supabase-js';
import { mergeViewCounts } from '@/lib/livepeer/view-count';
import { resolveVideoProviderId } from '@/lib/video-provider/config';
import { resolveFrameworksPlaybackAlias } from '@/lib/video-provider/frameworks/playback-alias';

async function resolveStoredPlaybackRow(
  supabase: SupabaseClient,
  playbackId: string,
): Promise<{ playbackId: string; viewsCount: number }> {
  const { data } = await supabase
    .from('video_assets')
    .select('views_count')
    .eq('playback_id', playbackId)
    .maybeSingle();

  if (data) {
    return {
      playbackId,
      viewsCount: data.views_count ?? 0,
    };
  }

  if (resolveVideoProviderId() === 'frameworks') {
    try {
      const canonical = await resolveFrameworksPlaybackAlias(playbackId);
      if (canonical && canonical !== playbackId) {
        const { data: canonicalData } = await supabase
          .from('video_assets')
          .select('views_count')
          .eq('playback_id', canonical)
          .maybeSingle();

        if (canonicalData) {
          return {
            playbackId: canonical,
            viewsCount: canonicalData.views_count ?? 0,
          };
        }
      }
    } catch {
      // Keep direct lookup fallback if alias lookup is unavailable.
    }
  }

  return { playbackId, viewsCount: 0 };
}

export async function getStoredViewsCount(
  supabase: SupabaseClient,
  playbackId: string,
): Promise<number> {
  const row = await resolveStoredPlaybackRow(supabase, playbackId);
  return row.viewsCount;
}

/**
 * Persists max(stored, livepeer) for a playback id. Never decreases views_count.
 */
export async function syncStoredViewsCount(
  supabase: SupabaseClient,
  playbackId: string,
  livepeerTotal: number,
): Promise<{ viewCount: number; updated: boolean }> {
  const { playbackId: storedPlaybackId, viewsCount: stored } =
    await resolveStoredPlaybackRow(supabase, playbackId);
  const merged = mergeViewCounts(stored, livepeerTotal);

  if (merged !== stored) {
    const { error } = await supabase
      .from('video_assets')
      .update({ views_count: merged })
      .eq('playback_id', storedPlaybackId);

    if (error) {
      throw error;
    }

    return { viewCount: merged, updated: true };
  }

  return { viewCount: merged, updated: false };
}
