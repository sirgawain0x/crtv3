import type { FetchAllViewsResult } from '@/app/api/livepeer/views';
import { createServiceClient } from '@/lib/sdk/supabase/service';
import { serverLogger } from '@/lib/utils/logger';
import { isVideoAssetId } from '../asset-id';
import { isFrameworksConfigured } from '../config';
import { VideoProviderNotConfiguredError } from '../errors';
import { frameworksGraphqlRequest } from '../frameworks-graphql';
import { resolveFrameworksPlaybackAlias } from './playback-alias';

const VOD_VIEWS_START_ISO = '2020-01-01T00:00:00.000Z';

const GET_VOD_VIEWS_WITH_RANGE = `
  query FrameworksVodViews($artifactHash: String!, $timeRange: TimeRangeInput) {
    analytics {
      health {
        vodRetention(artifactHash: $artifactHash, timeRange: $timeRange) {
          totalSessions
        }
        sessionQoeSummary(artifactHash: $artifactHash, timeRange: $timeRange) {
          sessionCount
          playedHours
        }
      }
    }
  }
`;

const GET_VOD_VIEWS_NO_RANGE = `
  query FrameworksVodViewsNoRange($artifactHash: String!) {
    analytics {
      health {
        vodRetention(artifactHash: $artifactHash) {
          totalSessions
        }
        sessionQoeSummary(artifactHash: $artifactHash) {
          sessionCount
          playedHours
        }
      }
    }
  }
`;

const GET_STREAM_VIEWS_WITH_RANGE = `
  query FrameworksStreamViews($streamId: ID!, $timeRange: TimeRangeInput) {
    analytics {
      usage {
        streaming {
          streamAnalyticsSummary(streamId: $streamId, timeRange: $timeRange) {
            rangeTotalViews
            rangeTotalSessions
            rangeViewerHours
          }
        }
      }
    }
  }
`;

const GET_STREAM_VIEWS_NO_RANGE = `
  query FrameworksStreamViewsNoRange($streamId: ID!) {
    analytics {
      usage {
        streaming {
          streamAnalyticsSummary(streamId: $streamId) {
            rangeTotalViews
            rangeTotalSessions
            rangeViewerHours
          }
        }
      }
    }
  }
`;

type VodViewsQueryData = {
  analytics?: {
    health?: {
      vodRetention?: { totalSessions?: number | null } | null;
      sessionQoeSummary?: {
        sessionCount?: number | null;
        playedHours?: number | null;
      } | null;
    } | null;
  } | null;
};

type StreamViewsQueryData = {
  analytics?: {
    usage?: {
      streaming?: {
        streamAnalyticsSummary?: {
          rangeTotalViews?: number | null;
          rangeTotalSessions?: number | null;
          rangeViewerHours?: number | null;
        } | null;
      } | null;
    } | null;
  } | null;
};

class FrameworksViewsLookupError extends Error {
  readonly name = 'FrameworksViewsLookupError';
}

function isTimeRangeConstraintError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const lower = message.toLowerCase();
  if (/\brate\s*limit\b/.test(lower)) return false;
  if (/\blimit exceeded\b/.test(lower) && !/\btimerange\b/.test(lower) && !/\btime\s*range\b/.test(lower)) {
    return false;
  }
  return (
    /\btimerange\b/.test(lower) ||
    /\btime\s*range\b/.test(lower) ||
    /\btime\s*window\b/.test(lower) ||
    /\b(range|window)\s+exceeds?\b/.test(lower) ||
    /\bexceeds?\s+(the\s+)?(maximum\s+)?(allowed\s+)?(time\s+)?(range|window)\b/.test(lower)
  );
}

function toNonNegativeInt(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
}

function hoursToPlaytimeMins(hours: unknown): number {
  const num = Number(hours);
  return Number.isFinite(num) && num > 0 ? Math.round(num * 60 * 100) / 100 : 0;
}

async function graphqlWithTimeRangeFallback<T>(
  queryWithRange: string,
  queryNoRange: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const timeRange = {
    start: VOD_VIEWS_START_ISO,
    end: new Date().toISOString(),
  };

  try {
    return await frameworksGraphqlRequest<T>(queryWithRange, {
      ...variables,
      timeRange,
    });
  } catch (error) {
    if (isTimeRangeConstraintError(error)) {
      return await frameworksGraphqlRequest<T>(queryNoRange, variables);
    }
    throw error;
  }
}

function trimmedIdentity(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export const FRAMEWORKS_PLAYBACK_IDENTITY_AMBIGUOUS = Symbol(
  'FRAMEWORKS_PLAYBACK_IDENTITY_AMBIGUOUS',
);

export type FrameworksPlaybackIdentityResult =
  | string
  | typeof FRAMEWORKS_PLAYBACK_IDENTITY_AMBIGUOUS
  | null;

/**
 * When duplicate playback_id rows exist, only trust a single unambiguous identity value.
 */
function resolveUnambiguousPlaybackIdentity(
  rows: Record<string, unknown>[] | null,
  field: string,
  context: { table: string; playbackId: string },
): FrameworksPlaybackIdentityResult {
  if (!rows?.length) return null;

  const values = rows
    .map((row) => trimmedIdentity(row[field]))
    .filter((value): value is string => value !== null);

  if (!values.length) return null;

  if (rows.length >= 2) {
    const distinct = new Set(values);
    if (distinct.size > 1) {
      serverLogger.warn('[frameworks views] ambiguous playback_id identity', {
        table: context.table,
        playbackId: context.playbackId,
        rowCount: rows.length,
      });
      return FRAMEWORKS_PLAYBACK_IDENTITY_AMBIGUOUS;
    }
  }

  return values[0];
}

function logAndThrowLookupError(
  source: string,
  error: { message: string },
): never {
  serverLogger.warn(`[frameworks views] ${source} lookup failed`, {
    message: error.message,
  });
  throw new FrameworksViewsLookupError(error.message);
}

async function resolveVodArtifactHash(
  candidates: string[],
): Promise<string | typeof FRAMEWORKS_PLAYBACK_IDENTITY_AMBIGUOUS | null> {
  const supabase = createServiceClient();

  for (const playbackId of candidates) {
    const { data: videoRows, error: videoError } = await supabase
      .from('video_assets')
      .select('asset_id')
      .eq('playback_id', playbackId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(2);

    if (videoError) {
      logAndThrowLookupError('video_assets', videoError);
    }
    const assetId = resolveUnambiguousPlaybackIdentity(
      videoRows,
      'asset_id',
      { table: 'video_assets', playbackId },
    );
    if (assetId === FRAMEWORKS_PLAYBACK_IDENTITY_AMBIGUOUS) {
      return FRAMEWORKS_PLAYBACK_IDENTITY_AMBIGUOUS;
    }
    if (assetId) {
      return assetId;
    }
  }

  for (const playbackId of candidates) {
    const { data: vodAccess, error: vodAccessError } = await supabase
      .from('frameworks_vod_access')
      .select('asset_id')
      .eq('playback_id', playbackId)
      .order('playback_id', { ascending: true })
      .maybeSingle();

    if (vodAccessError) {
      logAndThrowLookupError('frameworks_vod_access', vodAccessError);
    }
    if (
      typeof vodAccess?.asset_id === 'string' &&
      vodAccess.asset_id.trim()
    ) {
      return vodAccess.asset_id.trim();
    }
  }

  for (const playbackId of candidates) {
    const { data: imported, error: importError } = await supabase
      .from('frameworks_asset_imports')
      .select('frameworks_asset_id')
      .eq('frameworks_playback_id', playbackId)
      .eq('state', 'ready')
      .order('frameworks_playback_id', { ascending: true })
      .maybeSingle();

    if (importError) {
      logAndThrowLookupError('frameworks_asset_imports', importError);
    }
    if (
      typeof imported?.frameworks_asset_id === 'string' &&
      imported.frameworks_asset_id.trim()
    ) {
      return imported.frameworks_asset_id.trim();
    }
  }

  return null;
}

async function resolveStreamId(
  candidates: string[],
): Promise<string | typeof FRAMEWORKS_PLAYBACK_IDENTITY_AMBIGUOUS | null> {
  const supabase = createServiceClient();

  for (const playbackId of candidates) {
    const { data: streamRows, error } = await supabase
      .from('streams')
      .select('stream_id')
      .eq('playback_id', playbackId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(2);

    if (error) {
      logAndThrowLookupError('streams', error);
    }

    const streamId = resolveUnambiguousPlaybackIdentity(
      streamRows,
      'stream_id',
      { table: 'streams', playbackId },
    );
    if (streamId === FRAMEWORKS_PLAYBACK_IDENTITY_AMBIGUOUS) {
      return FRAMEWORKS_PLAYBACK_IDENTITY_AMBIGUOUS;
    }
    if (streamId) {
      return streamId;
    }
  }

  return null;
}

export async function fetchFrameworksViewMetrics(
  playbackId: string,
): Promise<FetchAllViewsResult> {
  if (!isFrameworksConfigured()) {
    return { ok: false, reason: 'not_configured', status: 503 };
  }

  if (!isVideoAssetId(playbackId)) {
    return { ok: false, reason: 'upstream_error', status: 400 };
  }

  let canonicalPlaybackId: string;
  try {
    canonicalPlaybackId = await resolveFrameworksPlaybackAlias(playbackId);
  } catch (error) {
    serverLogger.warn('[frameworks views] playback alias resolution failed', {
      message: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, reason: 'upstream_error' };
  }

  const candidates =
    canonicalPlaybackId !== playbackId
      ? [canonicalPlaybackId, playbackId]
      : [canonicalPlaybackId];

  try {
    const artifactHash = await resolveVodArtifactHash(candidates);
    if (artifactHash === FRAMEWORKS_PLAYBACK_IDENTITY_AMBIGUOUS) {
      return { ok: false, reason: 'ambiguous_playback_id' };
    }
    if (artifactHash) {
      const data = await graphqlWithTimeRangeFallback<VodViewsQueryData>(
        GET_VOD_VIEWS_WITH_RANGE,
        GET_VOD_VIEWS_NO_RANGE,
        { artifactHash },
      );

      const retentionSessions = toNonNegativeInt(
        data.analytics?.health?.vodRetention?.totalSessions,
      );
      const qoeSessions = toNonNegativeInt(
        data.analytics?.health?.sessionQoeSummary?.sessionCount,
      );
      const viewCount = Math.max(retentionSessions, qoeSessions);
      const playtimeMins = hoursToPlaytimeMins(
        data.analytics?.health?.sessionQoeSummary?.playedHours,
      );

      return {
        ok: true,
        metrics: {
          playbackId: canonicalPlaybackId,
          viewCount,
          playtimeMins,
          legacyViewCount: 0,
        },
      };
    }

    const streamId = await resolveStreamId(candidates);
    if (streamId === FRAMEWORKS_PLAYBACK_IDENTITY_AMBIGUOUS) {
      return { ok: false, reason: 'ambiguous_playback_id' };
    }
    if (streamId) {
      const data = await graphqlWithTimeRangeFallback<StreamViewsQueryData>(
        GET_STREAM_VIEWS_WITH_RANGE,
        GET_STREAM_VIEWS_NO_RANGE,
        { streamId },
      );

      const summary = data.analytics?.usage?.streaming?.streamAnalyticsSummary;
      const rangeTotalViews = toNonNegativeInt(summary?.rangeTotalViews);
      const rangeTotalSessions = toNonNegativeInt(summary?.rangeTotalSessions);
      const viewCount = Math.max(rangeTotalViews, rangeTotalSessions);
      const playtimeMins = hoursToPlaytimeMins(summary?.rangeViewerHours);

      return {
        ok: true,
        metrics: {
          playbackId: canonicalPlaybackId,
          viewCount,
          playtimeMins,
          legacyViewCount: 0,
        },
      };
    }

    return {
      ok: true,
      metrics: {
        playbackId: canonicalPlaybackId,
        viewCount: 0,
        playtimeMins: 0,
        legacyViewCount: 0,
      },
    };
  } catch (error) {
    if (error instanceof VideoProviderNotConfiguredError) {
      return { ok: false, reason: 'not_configured', status: 503 };
    }
    if (error instanceof FrameworksViewsLookupError) {
      return { ok: false, reason: 'upstream_error' };
    }
    serverLogger.warn('[frameworks views] GraphQL analytics query failed', {
      message: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, reason: 'upstream_error' };
  }
}
