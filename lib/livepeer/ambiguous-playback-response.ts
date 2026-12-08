import { NextResponse } from 'next/server';
import { PLATFORM_API_CORS_HEADERS } from '@/lib/middleware/x402Gate';

export const AMBIGUOUS_PLAYBACK_ID_CODE = 'AMBIGUOUS_PLAYBACK_ID' as const;

export function ambiguousPlaybackIdJson(playbackId: string) {
  return {
    success: false as const,
    playbackId,
    viewCount: null,
    ambiguousPlaybackId: true,
    code: AMBIGUOUS_PLAYBACK_ID_CODE,
  };
}

export function ambiguousPlaybackIdResponse(
  playbackId: string,
  init?: { headers?: HeadersInit; status?: number },
) {
  return NextResponse.json(ambiguousPlaybackIdJson(playbackId), {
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