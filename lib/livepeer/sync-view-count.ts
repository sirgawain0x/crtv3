import type { SupabaseClient } from '@supabase/supabase-js';
import { mergeViewCounts } from '@/lib/livepeer/view-count';
import { resolveVideoProviderId } from '@/lib/video-provider/config';
import { resolveFrameworksPlaybackAlias } from '@/lib/video-provider/frameworks/playback-alias';

export type StoredViewsLookupResult =
  | { status: 'found'; playbackId: string; viewsCount: number }
  | { status: 'not_found'; playbackId: string }
  | { status: 'ambiguous'; playbackId: string }
  | { status: 'error'; playbackId: string; message: string };

export class AmbiguousPlaybackIdError extends Error {
  readonly name = 'AmbiguousPlaybackIdError';

  constructor(readonly playbackId: string) {
    super(`Ambiguous playback_id rows for ${playbackId}`);
  }
}

async function lookupVideoAssetsViewsByPlaybackId(
  supabase: SupabaseClient,
  playbackId: string,
): Promise<StoredViewsLookupResult> {
  const { data, error } = await supabase
    .from('video_assets')
    .select('views_count')
    .eq('playback_id', playbackId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(2);

  if (error) {
    return { status: 'error', playbackId, message: error.message };
  }

  if (!data?.length) {
    return { status: 'not_found', playbackId };
  }

  if (data.length >= 2) {
    return { status: 'ambiguous', playbackId };
  }

  return {
    status: 'found',
    playbackId,
    viewsCount: data[0].views_count ?? 0,
  };
}

/**
 * Resolves stored views_count for a playback id, detecting duplicate catalog rows.
 */
export async function resolveStoredViewsLookup(
  supabase: SupabaseClient,
  playbackId: string,
): Promise<StoredViewsLookupResult> {
  const direct = await lookupVideoAssetsViewsByPlaybackId(supabase, playbackId);
  if (direct.status !== 'not_found') {
    return direct;
  }

  if (resolveVideoProviderId() === 'frameworks') {
    try {
      const canonical = await resolveFrameworksPlaybackAlias(playbackId);
      if (canonical && canonical !== playbackId) {
        return lookupVideoAssetsViewsByPlaybackId(supabase, canonical);
      }
    } catch {
      // Keep direct not_found if alias lookup is unavailable.
    }
  }

  return direct;
}

export async function getStoredViewsCount(
  supabase: SupabaseClient,
  playbackId: string,
): Promise<number> {
  const lookup = await resolveStoredViewsLookup(supabase, playbackId);
  if (lookup.status === 'found') {
    return lookup.viewsCount;
  }
  if (lookup.status === 'not_found') {
    return 0;
  }
  if (lookup.status === 'ambiguous') {
    throw new AmbiguousPlaybackIdError(playbackId);
  }
  throw new Error(lookup.message);
}

/**
 * Persists max(stored, livepeer) for a playback id. Never decreases views_count.
 */
export async function syncStoredViewsCount(
  supabase: SupabaseClient,
  playbackId: string,
  livepeerTotal: number,
): Promise<{ viewCount: number; updated: boolean }> {
  const lookup = await resolveStoredViewsLookup(supabase, playbackId);
  if (lookup.status === 'ambiguous') {
    throw new AmbiguousPlaybackIdError(playbackId);
  }
  if (lookup.status === 'error') {
    throw new Error(lookup.message);
  }

  const storedPlaybackId = lookup.playbackId;
  const stored = lookup.status === 'found' ? lookup.viewsCount : 0;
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