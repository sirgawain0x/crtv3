import type { AssetSummary } from "../types";
import {
  bunnyStreamApiKey,
  bunnyStreamCdnHostname,
  bunnyStreamLibraryId,
} from "../config";
import { VideoProviderNotConfiguredError } from "../errors";
import { buildBunnyThumbnailUrl } from "./url";

const BUNNY_STREAM_API_BASE = "https://video.bunnycdn.com";
const REQUEST_TIMEOUT_MS = 30_000;

export type BunnyVideo = {
  guid: string;
  videoLibraryId?: number;
  title?: string;
  dateUploaded?: string;
  views?: number;
  status?: number;
  length?: number;
  encodeProgress?: number;
  width?: number;
  height?: number;
  thumbnailFileName?: string;
};

export type BunnyVideoListResponse = {
  totalItems?: number;
  currentPage?: number;
  itemsPerPage?: number;
  items?: BunnyVideo[];
};

function requireBunnyCredentials(): { libraryId: string; apiKey: string } {
  const libraryId = bunnyStreamLibraryId();
  const apiKey = bunnyStreamApiKey();
  if (!libraryId || !apiKey) {
    throw new VideoProviderNotConfiguredError("bunny");
  }
  return { libraryId, apiKey };
}

function bunnyHeaders(apiKey: string, hasBody: boolean): HeadersInit {
  return {
    AccessKey: apiKey,
    Accept: "application/json",
    ...(hasBody ? { "Content-Type": "application/json" } : {}),
  };
}

/**
 * Bunny Stream REST API video `status` enum (from GET/LIST video responses).
 * Note: REST status codes differ from webhook `Status` codes (e.g. REST 3 is
 * "Transcoding", whereas webhook 3 is "Finished").
 */
export const BUNNY_REST_VIDEO_STATUS = {
  CREATED: 0,
  UPLOADED: 1,
  PROCESSING: 2,
  TRANSCODING: 3,
  FINISHED: 4,
  ERROR: 5,
  UPLOAD_FAILED: 6,
} as const;

/**
 * Bunny Stream webhook event `Status` enum (from POST webhook payloads).
 */
export const BUNNY_WEBHOOK_STATUS = {
  QUEUED: 0,
  PROCESSING: 1,
  ENCODING: 2,
  FINISHED: 3,
  RESOLUTION_FINISHED: 4,
  FAILED: 5,
  PRESIGNED_UPLOAD_STARTED: 6,
  PRESIGNED_UPLOAD_FINISHED: 7,
  PRESIGNED_UPLOAD_FAILED: 8,
  CAPTIONS_GENERATED: 9,
  TITLE_OR_DESCRIPTION_GENERATED: 10,
} as const;

export function bunnyRestStatusLabel(status?: number): string {
  switch (status) {
    case BUNNY_REST_VIDEO_STATUS.CREATED:
      return "created";
    case BUNNY_REST_VIDEO_STATUS.UPLOADED:
      return "uploaded";
    case BUNNY_REST_VIDEO_STATUS.PROCESSING:
      return "processing";
    case BUNNY_REST_VIDEO_STATUS.TRANSCODING:
      return "transcoding";
    case BUNNY_REST_VIDEO_STATUS.FINISHED:
      return "finished";
    case BUNNY_REST_VIDEO_STATUS.ERROR:
      return "error";
    case BUNNY_REST_VIDEO_STATUS.UPLOAD_FAILED:
      return "upload_failed";
    default:
      return "unknown";
  }
}

export const bunnyStatusLabel = bunnyRestStatusLabel;

export function mapBunnyRestStatusToPhase(status?: number): {
  phase: "processing" | "ready" | "failed";
} {
  if (status === BUNNY_REST_VIDEO_STATUS.FINISHED) return { phase: "ready" };
  if (
    status === BUNNY_REST_VIDEO_STATUS.ERROR ||
    status === BUNNY_REST_VIDEO_STATUS.UPLOAD_FAILED
  ) {
    return { phase: "failed" };
  }
  return { phase: "processing" };
}

export const mapBunnyStatusToPhase = mapBunnyRestStatusToPhase;

export function bunnyWebhookStatusLabel(status?: number): string {
  switch (status) {
    case BUNNY_WEBHOOK_STATUS.QUEUED:
      return "queued";
    case BUNNY_WEBHOOK_STATUS.PROCESSING:
      return "processing";
    case BUNNY_WEBHOOK_STATUS.ENCODING:
      return "encoding";
    case BUNNY_WEBHOOK_STATUS.FINISHED:
      return "finished";
    case BUNNY_WEBHOOK_STATUS.RESOLUTION_FINISHED:
      return "resolution_finished";
    case BUNNY_WEBHOOK_STATUS.FAILED:
      return "failed";
    case BUNNY_WEBHOOK_STATUS.PRESIGNED_UPLOAD_STARTED:
      return "presigned_upload_started";
    case BUNNY_WEBHOOK_STATUS.PRESIGNED_UPLOAD_FINISHED:
      return "presigned_upload_finished";
    case BUNNY_WEBHOOK_STATUS.PRESIGNED_UPLOAD_FAILED:
      return "presigned_upload_failed";
    case BUNNY_WEBHOOK_STATUS.CAPTIONS_GENERATED:
      return "captions_generated";
    case BUNNY_WEBHOOK_STATUS.TITLE_OR_DESCRIPTION_GENERATED:
      return "title_or_description_generated";
    default:
      return "unknown";
  }
}

export function isBunnyWebhookPlayableStatus(status?: number): boolean {
  return (
    status === BUNNY_WEBHOOK_STATUS.FINISHED ||
    status === BUNNY_WEBHOOK_STATUS.RESOLUTION_FINISHED
  );
}

export function mapBunnyVideoToAssetSummary(
  video: BunnyVideo,
  cdnHostname?: string,
): AssetSummary {
  const host = cdnHostname ?? bunnyStreamCdnHostname();
  const playbackUrl = host
    ? `https://${host}/${encodeURIComponent(video.guid)}/playlist.m3u8`
    : undefined;
  return {
    id: video.guid,
    name: video.title,
    playbackId: video.guid,
    playbackUrl,
    source: { type: "vod" },
    videoSpec:
      typeof video.length === "number" && Number.isFinite(video.length)
        ? { duration: Math.round(video.length) }
        : undefined,
    status: mapBunnyStatusToPhase(video.status),
    providerProcessingStatus: bunnyStatusLabel(video.status),
  };
}

export function resolveBunnyVideoThumbnailUrl(
  video: BunnyVideo,
  cdnHostname?: string,
): string | null {
  const host = cdnHostname ?? bunnyStreamCdnHostname();
  if (!host || !video.guid) return null;
  if (video.thumbnailFileName?.trim()) {
    return `https://${host}/${encodeURIComponent(video.guid)}/${encodeURIComponent(video.thumbnailFileName.trim())}`;
  }
  return buildBunnyThumbnailUrl(video.guid, host);
}

export async function createBunnyVideo(title: string): Promise<BunnyVideo> {
  const { libraryId, apiKey } = requireBunnyCredentials();
  const res = await fetch(`${BUNNY_STREAM_API_BASE}/library/${encodeURIComponent(libraryId)}/videos`, {
    method: "POST",
    headers: bunnyHeaders(apiKey, true),
    body: JSON.stringify({ title: title.trim() || "Untitled video" }),
    cache: "no-store",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Bunny Stream create video failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as BunnyVideo;
  if (!data?.guid?.trim()) {
    throw new Error("Bunny Stream returned no video guid");
  }
  return data;
}

export async function getBunnyVideo(videoId: string): Promise<BunnyVideo | null> {
  const { libraryId, apiKey } = requireBunnyCredentials();
  const res = await fetch(
    `${BUNNY_STREAM_API_BASE}/library/${encodeURIComponent(libraryId)}/videos/${encodeURIComponent(videoId)}`,
    {
      method: "GET",
      headers: bunnyHeaders(apiKey, false),
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`Bunny Stream get video failed (HTTP ${res.status})`);
  }
  return (await res.json()) as BunnyVideo;
}

export async function listBunnyVideos(
  page = 1,
  itemsPerPage = 50,
): Promise<BunnyVideoListResponse> {
  const { libraryId, apiKey } = requireBunnyCredentials();
  const params = new URLSearchParams({
    page: String(page),
    itemsPerPage: String(itemsPerPage),
    orderBy: "date",
  });
  const res = await fetch(
    `${BUNNY_STREAM_API_BASE}/library/${encodeURIComponent(libraryId)}/videos?${params}`,
    {
      method: "GET",
      headers: bunnyHeaders(apiKey, false),
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );
  if (!res.ok) {
    throw new Error(`Bunny Stream list videos failed (HTTP ${res.status})`);
  }
  return (await res.json()) as BunnyVideoListResponse;
}

export async function deleteBunnyVideo(videoId: string): Promise<void> {
  const { libraryId, apiKey } = requireBunnyCredentials();
  const res = await fetch(
    `${BUNNY_STREAM_API_BASE}/library/${encodeURIComponent(libraryId)}/videos/${encodeURIComponent(videoId)}`,
    {
      method: "DELETE",
      headers: bunnyHeaders(apiKey, false),
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );
  if (res.status === 404) {
    return;
  }
  if (!res.ok) {
    throw new Error(`Bunny Stream delete video failed (HTTP ${res.status})`);
  }
}
