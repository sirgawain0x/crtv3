import type {
  CreatorAnalyticsTimeseriesPoint,
  CreatorDbVideo,
} from '@/lib/livepeer/creator-analytics';
import { serverLogger } from '@/lib/utils/logger';
import { isVideoAssetId } from '../asset-id';
import { isFrameworksConfigured } from '../config';
import { frameworksGraphqlRequest } from '../frameworks-graphql';

const MAX_CREATOR_ANALYTICS_VIDEOS = 50;
const CHUNK_SIZE = 10;

type AnalyticsHealthChunkData = {
  analytics?: {
    health?: Record<string, unknown> | null;
  } | null;
};

type VodRetentionAliasResult = {
  totalSessions?: number | null;
};

type SessionQoeAliasResult = {
  sessionCount?: number | null;
  playedHours?: number | null;
};

type SessionQoeTimeSeriesItem = {
  timestamp?: string | null;
  sessionCount?: number | null;
  playedHours?: number | null;
};

function isTimeRangeConstraintError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const lower = message.toLowerCase();
  if (/\brate\s*limit\b/.test(lower)) return false;
  if (
    /\blimit exceeded\b/.test(lower) &&
    !/\btimerange\b/.test(lower) &&
    !/\btime\s*range\b/.test(lower)
  ) {
    return false;
  }
  return (
    /\btimerange\b/.test(lower) ||
    /\btime\s*range\b/.test(lower) ||
    /\btime\s*window\b/.test(lower) ||
    /\b(range|window)\s+exceeds?\b/.test(lower) ||
    /\bexceeds?\s+(the\s+)?(maximum\s+)?(allowed\s+)?(time\s+)?(range|window)\b/.test(
      lower,
    )
  );
}

function toNonNegativeInt(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
}

function roundTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

function buildChunkQuery(
  chunkLength: number,
  includeTimeRange: boolean,
): string {
  const varDefs: string[] = ['$interval: String'];
  if (includeTimeRange) {
    varDefs.push('$timeRange: TimeRangeInput');
  }
  for (let i = 0; i < chunkLength; i += 1) {
    varDefs.push(`$h${i}: String!`);
  }

  const timeRangeArg = includeTimeRange ? ', timeRange: $timeRange' : '';
  const selections = Array.from({ length: chunkLength }, (_, i) => [
    `r${i}: vodRetention(artifactHash: $h${i}${timeRangeArg}) { totalSessions }`,
    `q${i}: sessionQoeSummary(artifactHash: $h${i}${timeRangeArg}) { sessionCount playedHours }`,
    `t${i}: sessionQoeTimeSeries(artifactHash: $h${i}${timeRangeArg}, interval: $interval) { timestamp sessionCount playedHours }`,
  ]).flat();

  return `
    query CreatorFrameworksAnalytics(${varDefs.join(', ')}) {
      analytics {
        health {
          ${selections.join('\n          ')}
        }
      }
    }
  `;
}

export async function fetchCreatorFrameworksMetrics(params: {
  videos: CreatorDbVideo[];
  from: Date;
  to: Date;
  timeStep?: 'hour' | 'day' | 'week' | 'month' | 'year';
}): Promise<{
  byPlayback: Map<string, { viewCount: number; playtimeMins: number }>;
  timeseries: CreatorAnalyticsTimeseriesPoint[];
  available: boolean;
}> {
  const byPlayback = new Map<
    string,
    { viewCount: number; playtimeMins: number }
  >();

  if (!isFrameworksConfigured()) {
    return {
      byPlayback,
      timeseries: [],
      available: false,
    };
  }

  const targetVideos = params.videos
    .filter(
      (v): v is CreatorDbVideo & { asset_id: string } =>
        Boolean(v.playback_id?.trim()) && isVideoAssetId(v.asset_id?.trim()),
    )
    .slice(0, MAX_CREATOR_ANALYTICS_VIDEOS);

  if (targetVideos.length === 0) {
    return {
      byPlayback,
      timeseries: [],
      available: true,
    };
  }

  const interval = params.timeStep === 'hour' ? '1h' : '1d';
  const timeRange = {
    start: params.from.toISOString(),
    end: params.to.toISOString(),
  };

  const timeseriesMap = new Map<number, CreatorAnalyticsTimeseriesPoint>();
  let anyChunkSucceeded = false;

  for (let start = 0; start < targetVideos.length; start += CHUNK_SIZE) {
    const chunk = targetVideos.slice(start, start + CHUNK_SIZE);
    const hashVars: Record<string, string> = {};
    chunk.forEach((video, i) => {
      hashVars[`h${i}`] = video.asset_id.trim();
    });

    let data: AnalyticsHealthChunkData;
    try {
      data = await frameworksGraphqlRequest<AnalyticsHealthChunkData>(
        buildChunkQuery(chunk.length, true),
        {
          ...hashVars,
          interval,
          timeRange,
        },
      );
    } catch (error) {
      if (isTimeRangeConstraintError(error)) {
        try {
          data = await frameworksGraphqlRequest<AnalyticsHealthChunkData>(
            buildChunkQuery(chunk.length, false),
            {
              ...hashVars,
              interval,
            },
          );
        } catch (fallbackError) {
          serverLogger.warn(
            '[frameworks creator analytics] chunk fallback query failed',
            {
              message:
                fallbackError instanceof Error
                  ? fallbackError.message
                  : String(fallbackError),
            },
          );
          continue;
        }
      } else {
        serverLogger.warn('[frameworks creator analytics] chunk query failed', {
          message: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
    }

    anyChunkSucceeded = true;
    const health = data.analytics?.health ?? {};

    chunk.forEach((video, i) => {
      const retention = health[`r${i}`] as VodRetentionAliasResult | undefined;
      const qoe = health[`q${i}`] as SessionQoeAliasResult | undefined;
      const series = health[`t${i}`] as SessionQoeTimeSeriesItem[] | undefined;

      const retentionSessions = toNonNegativeInt(retention?.totalSessions);
      const qoeSessions = toNonNegativeInt(qoe?.sessionCount);
      const viewCount = Math.max(retentionSessions, qoeSessions);

      const playedHours = Number(qoe?.playedHours ?? 0);
      const playtimeMins =
        Number.isFinite(playedHours) && playedHours > 0
          ? roundTwoDecimals(playedHours * 60)
          : 0;

      const playbackId = video.playback_id.trim();
      const prev = byPlayback.get(playbackId);
      byPlayback.set(playbackId, {
        viewCount: Math.max(prev?.viewCount ?? 0, viewCount),
        playtimeMins: Math.max(prev?.playtimeMins ?? 0, playtimeMins),
      });

      if (Array.isArray(series)) {
        for (const bucket of series) {
          if (!bucket?.timestamp) continue;
          const ts = Date.parse(bucket.timestamp);
          if (!Number.isFinite(ts)) continue;
          const bucketViews = toNonNegativeInt(bucket.sessionCount);
          const bucketHours = Number(bucket.playedHours ?? 0);
          const bucketMins =
            Number.isFinite(bucketHours) && bucketHours > 0
              ? bucketHours * 60
              : 0;

          const existing = timeseriesMap.get(ts) ?? {
            timestamp: ts,
            viewCount: 0,
            playtimeMins: 0,
          };
          timeseriesMap.set(ts, {
            timestamp: ts,
            viewCount: existing.viewCount + bucketViews,
            playtimeMins: existing.playtimeMins + bucketMins,
          });
        }
      }
    });
  }

  const timeseries = [...timeseriesMap.values()]
    .map((point) => ({
      ...point,
      playtimeMins: roundTwoDecimals(point.playtimeMins),
    }))
    .sort((a, b) => a.timestamp - b.timestamp);

  return {
    byPlayback,
    timeseries,
    available: anyChunkSucceeded,
  };
}
