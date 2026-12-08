import { withPlatformApiPaymentHeaders } from "@/lib/payments/payment-response";
import { NextRequest, NextResponse } from 'next/server';
import { fetchAllViews } from '@/app/api/livepeer/views';
import { createServiceClient } from '@/lib/sdk/supabase/service';
import {
  mergeViewCounts,
  resolveViewCountSource,
  sumLivepeerViewMetrics,
} from '@/lib/livepeer/view-count';
import {
  ambiguousMetricsPlaybackIdJson,
  ambiguousPlaybackIdJson,
  ambiguousPlaybackNoStoreHeaders,
} from '@/lib/livepeer/ambiguous-playback-response';
import { resolveStoredViewsLookup } from '@/lib/livepeer/sync-view-count';
import { serverLogger } from '@/lib/utils/logger';
import { LIVEPEER_NOT_CONFIGURED } from '@/lib/sdk/livepeer/studioAuth';
import { resolveVideoProviderId } from '@/lib/video-provider/config';
import {
  platformApiOptionsResponse,
  requirePlatformApiAccess,
} from '@/lib/middleware/platformApiAccess';
import { PLATFORM_API_CORS_HEADERS } from '@/lib/middleware/x402Gate';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';

const noStoreHeaders = {
  'Cache-Control': 'no-store, no-cache, max-age=0, must-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
  ...PLATFORM_API_CORS_HEADERS,
};

/**
 * Read-only endpoint: returns max(Livepeer views, database views_count).
 */
export async function OPTIONS() {
  return platformApiOptionsResponse();
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ playbackId: string }> },
) {
  const access = await requirePlatformApiAccess(request, { resource: 'views.metrics' });
  if (!access.allowed) {
    return access.response;
  }

  try {
    const { playbackId } = await params;

    if (!playbackId) {
      return withPlatformApiPaymentHeaders(NextResponse.json(
        { error: 'Playback ID is required', code: 'PLAYBACK_ID_REQUIRED' },
        { status: 400, headers: noStoreHeaders },
      ), access);
    }

    const isFrameworks = resolveVideoProviderId() === 'frameworks';
    const supabase = createServiceClient();
    const storedLookup = await resolveStoredViewsLookup(supabase, playbackId);

    if (storedLookup.status === 'ambiguous') {
      return withPlatformApiPaymentHeaders(
        NextResponse.json(ambiguousPlaybackIdJson(playbackId), {
          status: 409,
          headers: ambiguousPlaybackNoStoreHeaders,
        }),
        access,
      );
    }

    if (storedLookup.status === 'error') {
      return withPlatformApiPaymentHeaders(
        NextResponse.json(
          {
            success: false,
            playbackId,
            code: 'DATABASE_ERROR',
            error: 'Unable to read stored view count',
          },
          { status: 503, headers: ambiguousPlaybackNoStoreHeaders },
        ),
        access,
      );
    }

    const dbViewCount =
      storedLookup.status === 'found' ? storedLookup.viewsCount : 0;

    const viewsResult = await fetchAllViews(playbackId);

    if (!viewsResult.ok && viewsResult.reason === 'ambiguous_playback_id') {
      const storedViewCount =
        storedLookup.status === 'found' ? storedLookup.viewsCount : null;
      return withPlatformApiPaymentHeaders(
        NextResponse.json(
          ambiguousMetricsPlaybackIdJson(playbackId, storedViewCount),
          {
            status: 409,
            headers: ambiguousPlaybackNoStoreHeaders,
          },
        ),
        access,
      );
    }
    const livepeerAvailable = viewsResult.ok;
    const livepeerTotal = viewsResult.ok
      ? sumLivepeerViewMetrics(viewsResult.metrics)
      : 0;

    if (!viewsResult.ok && viewsResult.reason === 'not_configured') {
      if (isFrameworks || dbViewCount > 0) {
        return withPlatformApiPaymentHeaders(NextResponse.json(
          {
            success: true,
            source: 'database' as const,
            playbackId,
            totalViews: dbViewCount,
            viewCount: dbViewCount,
            playtimeMins: 0,
            legacyViewCount: 0,
            livepeerAvailable: false,
            ...(!isFrameworks ? { code: LIVEPEER_NOT_CONFIGURED } : {}),
          },
          { headers: noStoreHeaders },
        ), access);
      }

      return withPlatformApiPaymentHeaders(NextResponse.json(
        {
          error: 'Livepeer is not configured',
          code: LIVEPEER_NOT_CONFIGURED,
        },
        { status: 503, headers: noStoreHeaders },
      ), access);
    }

    const displayTotal = mergeViewCounts(dbViewCount, livepeerTotal);
    const source = resolveViewCountSource(
      livepeerTotal,
      dbViewCount,
      isFrameworks ? 'frameworks' : 'livepeer',
    );

    return withPlatformApiPaymentHeaders(NextResponse.json(
      {
        success: true,
        source,
        playbackId,
        totalViews: displayTotal,
        viewCount: displayTotal,
        playtimeMins: viewsResult.ok ? viewsResult.metrics.playtimeMins : 0,
        legacyViewCount: 0,
        livepeerAvailable,
        ...(!livepeerAvailable
          ? {
              code: isFrameworks
                ? ('FRAMEWORKS_VIEWS_UNAVAILABLE' as const)
                : ('LIVEPEER_VIEWS_UNAVAILABLE' as const),
            }
          : {}),
      },
      { headers: noStoreHeaders },
    ), access);
  } catch (error) {
    serverLogger.error('Error fetching view metrics:', error);
    return withPlatformApiPaymentHeaders(NextResponse.json(
      { error: 'Internal server error', code: 'VIEW_METRICS_ERROR' },
      { status: 500, headers: noStoreHeaders },
    ), access);
  }
}
