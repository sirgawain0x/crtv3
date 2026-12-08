import { NextResponse } from 'next/server';
import { PLATFORM_API_CORS_HEADERS } from '@/lib/middleware/x402Gate';

export const AMBIGUOUS_PLAYBACK_ID_CODE = 'AMBIGUOUS_PLAYBACK_ID' as const;

export function ambiguousPlaybackIdJson(
  playbackId: string,
  viewCount: number | null = null,
) {
  return {
    success: false as const,
    playbackId,
    viewCount,
    ambiguousPlaybackId: true,
    code: AMBIGUOUS_PLAYBACK_ID_CODE,
  };
}

/** Metrics identity is ambiguous; return stored count when catalog row is unique. */
export function ambiguousMetricsPlaybackIdJson(
  playbackId: string,
  storedViewCount: number | null,
) {
  return ambiguousPlaybackIdJson(playbackId, storedViewCount);
}

export function ambiguousPlaybackIdResponse(
  playbackId: string,
  init?: { headers?: HeadersInit; status?: number; viewCount?: number | null },
) {
  const viewCount =
    init?.viewCount !== undefined ? init.viewCount : null;
  return NextResponse.json(ambiguousPlaybackIdJson(playbackId, viewCount), {
    status: init?.status ?? 409,
    headers: init?.headers,
  });
}

export const ambiguousPlaybackNoStoreHeaders = {
  'Cache-Control': 'no-store, no-cache, max-age=0, must-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
  ...PLATFORM_API_CORS_HEADERS,
};