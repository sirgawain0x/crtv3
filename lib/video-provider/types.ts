/** Shared DTOs across Livepeer Studio and FrameWorks providers. */

export type CreatorIdRef = {
  type?: string;
  value?: string;
};

export type StreamSummary = {
  id: string;
  playbackId?: string;
  streamKey?: string;
  name?: string;
  isActive?: boolean;
  creatorId?: CreatorIdRef;
};

export type CreateStreamParams = {
  name: string;
  profiles: Array<Record<string, unknown>>;
  record: boolean;
  playbackPolicy: Record<string, unknown>;
  creatorId: string;
};

export type CreatedStream = {
  streamId: string;
  playbackId: string;
  streamKey: string;
};

export type StreamSession = {
  id: string;
  /** Livepeer session.parentId — parent stream id (OpenAPI Session schema). */
  parentId?: string;
  recordingStatus?: string;
  recordingUrl?: string;
  mp4Url?: string;
  sourceSegmentsDuration?: number;
  createdAt?: number;
};

/**
 * Subset of Livepeer Studio asset source (api/studio.yaml / SDK Asset3 + recording).
 * Clip sources: type clip + optional sourceId, sessionId, playbackId, assetId, requesterId.
 */
export type AssetSource = {
  type?: string;
  sessionId?: string;
  streamId?: string;
  sourceId?: string;
  playbackId?: string;
  assetId?: string;
  requesterId?: string;
};

export type AssetSummary = {
  id: string;
  name?: string;
  playbackId?: string;
  playbackUrl?: string;
  source?: AssetSource;
  videoSpec?: { duration?: number };
  status?: { phase?: string; errorMessage?: string };
  creatorId?: CreatorIdRef;
  /** Raw provider processing status before phase normalization (safe to persist when sanitized). */
  providerProcessingStatus?: string;
};

export type CreateClipParams = {
  /** Provider stream ID resolved by the server from playbackId. */
  streamId?: string;
  playbackId: string;
  sessionId: string;
  startTime: number;
  endTime: number;
  name?: string;
};

export type CreateClipResult = {
  playbackUrl: string;
  assetId: string;
  newPlaybackId: string;
  error?: string;
};

export type PlaybackThumbnailSource = {
  type?: string;
  hrn?: string;
  url?: string;
};

export type PlaybackInfoResult = {
  error?: unknown;
  playbackInfo?: {
    meta?: { source?: PlaybackThumbnailSource[] };
  };
};
