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

function isTimeRangeConstraintError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /\b(range|timeRange|window|limit)\b/i.test(message);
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

async function resolveVodArtifactHash(
  candidates: string[],
): Promise<string | null> {
  const supabase = createServiceClient();

  const { data: videoAsset, error: videoError } = await supabase
    .from('video_assets')
    .select('asset_id')
    .in('playback_id', candidates)
    .limit(1)
    .maybeSingle();

  if (videoError) {
    serverLogger.warn('[frameworks views] video_assets lookup failed', {
      message: videoError.message,
    });
  } else if (
    typeof videoAsset?.asset_id === 'string' &&
    videoAsset.asset_id.trim()
  ) {
    return videoAsset.asset_id.trim();
  }

  const { data: vodAccess, error: vodAccessError } = await supabase
    .from('frameworks_vod_access')
    .select('asset_id')
    .in('playback_id', candidates)
    .limit(1)
    .maybeSingle();

  if (vodAccessError) {
    serverLogger.warn('[frameworks views] frameworks_vod_access lookup failed', {
      message: vodAccessError.message,
    });
  } else if (
    typeof vodAccess?.asset_id === 'string' &&
    vodAccess.asset_id.trim()
  ) {
    return vodAccess.asset_id.trim();
  }

  const { data: imported, error: importError } = await supabase
    .from('frameworks_asset_imports')
    .select('frameworks_asset_id')
    .in('frameworks_playback_id', candidates)
    .eq('state', 'ready')
    .limit(1)
    .maybeSingle();

  if (importError) {
    serverLogger.warn(
      '[frameworks views] frameworks_asset_imports lookup failed',
      { message: importError.message },
    );
  } else if (
    typeof imported?.frameworks_asset_id === 'string' &&
    imported.frameworks_asset_id.trim()
  ) {
    return imported.frameworks_asset_id.trim();
  }

  return null;
}

async function resolveStreamId(candidates: string[]): Promise<string | null> {
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from('streams')
    .select('stream_id')
    .in('playback_id', candidates)
    .limit(1)
    .maybeSingle();

  if (error) {
    serverLogger.warn('[frameworks views] streams lookup failed', {
      message: error.message,
    });
    return null;
  }

  return typeof data?.stream_id === 'string' && data.stream_id.trim()
    ? data.stream_id.trim()
    : null;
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
    serverLogger.warn('[frameworks views] GraphQL analytics query failed', {
      message: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, reason: 'upstream_error' };
  }
}
