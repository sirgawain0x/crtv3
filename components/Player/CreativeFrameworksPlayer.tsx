"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Player } from "@livepeer-frameworks/player-react";
import "@livepeer-frameworks/player-react/player.css";
import type {
  ContentEndpoints,
  PlaybackMode,
  PlayerController,
  PlayerOptions,
  PlayerProps,
  PlayerState,
  PlayerStateContext,
} from "@livepeer-frameworks/player-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type FrameworksContentType = NonNullable<PlayerProps["contentType"]>;

export type CreativeFrameworksPlayerProps = {
  contentId: string;
  contentType?: FrameworksContentType;
  viewerJwt?: string | null;
  thumbnailUrl?: string | null;
  gatewayUrl?: string;
  endpoints?: ContentEndpoints;
  autoplay?: boolean;
  muted?: boolean;
  playbackMode?: PlaybackMode;
  forcePlayer?: string;
  authTransport?: "query" | "header";
  className?: string;
  onPlay?: () => void;
  onTimeUpdate?: (currentTimeSeconds: number, video: HTMLVideoElement) => void;
  onStateChange?: (state: PlayerState, context?: PlayerStateContext) => void;
  onVideoElementChange?: (video: HTMLVideoElement | null) => void;
  onRetry?: () => void;
  overlayChildren?: React.ReactNode;
};

const ERROR_STATES = new Set<PlayerState>(["gateway_error", "no_endpoint", "error"]);

function shouldRetryFrameworksHls(
  retryConfig: { maxNumRetry: number } | null | undefined,
  retryCount: number,
  isTimeout: boolean,
  loaderResponse?: { code?: number },
): boolean {
  if (!retryConfig || retryCount >= retryConfig.maxNumRetry) return false;
  const status = loaderResponse?.code;
  if (typeof status === "number" && status >= 400 && status < 500) return false;
  if (isTimeout) return true;
  if (typeof status === "number" && status >= 500 && status < 600) return true;
  if (status === 0 && typeof navigator !== "undefined" && navigator.onLine === false) return true;
  return false;
}

export function CreativeFrameworksPlayer({
  contentId,
  contentType = "vod",
  viewerJwt,
  thumbnailUrl,
  gatewayUrl,
  endpoints,
  autoplay = false,
  muted = false,
  playbackMode,
  forcePlayer,
  authTransport = "query",
  className,
  onPlay,
  onTimeUpdate,
  onStateChange,
  onVideoElementChange,
  onRetry,
  overlayChildren,
}: CreativeFrameworksPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<PlayerController | null>(null);
  const [playerState, setPlayerState] = useState<PlayerState>("booting");
  const [errorDetail, setErrorDetail] = useState<string | null>(null);

  const resolvedMode: PlaybackMode =
    playbackMode ?? (contentType === "vod" || contentType === "clip" ? "quality" : "auto");

  // player-core@0.7.2 ranks optional VideoJsPlayer (priority 2) ahead of HlsJsPlayer (priority 3)
  // on Firefox; default MSE-capable VOD/clip playback to hlsjs unless video.js or forcePlayer is set.
  const resolvedForcePlayer = useMemo(() => {
    if (forcePlayer !== undefined) return forcePlayer;
    if (contentType !== "vod" && contentType !== "clip") return undefined;
    if (
      typeof window !== "undefined" &&
      ("MediaSource" in window || "ManagedMediaSource" in window)
    ) {
      return "hlsjs";
    }
    return undefined;
  }, [forcePlayer, contentType]);

  const playerOptions = useMemo<Partial<PlayerOptions>>(
    () => ({
      autoplay,
      muted,
      playbackMode: resolvedMode,
      ...(resolvedForcePlayer ? { forcePlayer: resolvedForcePlayer } : {}),
      hlsConfig: {
        manifestLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 15_000,
            maxLoadTimeMs: 30_000,
            timeoutRetry: {
              maxNumRetry: 3,
              retryDelayMs: 1000,
              maxRetryDelayMs: 8000,
              backoff: "exponential",
              shouldRetry: shouldRetryFrameworksHls,
            },
            errorRetry: {
              maxNumRetry: 3,
              retryDelayMs: 1000,
              maxRetryDelayMs: 8000,
              backoff: "exponential",
              shouldRetry: shouldRetryFrameworksHls,
            },
          },
        },
        playlistLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 15_000,
            maxLoadTimeMs: 20_000,
            timeoutRetry: {
              maxNumRetry: 2,
              retryDelayMs: 1000,
              maxRetryDelayMs: 6000,
              backoff: "exponential",
              shouldRetry: shouldRetryFrameworksHls,
            },
            errorRetry: {
              maxNumRetry: 2,
              retryDelayMs: 1000,
              maxRetryDelayMs: 6000,
              backoff: "exponential",
              shouldRetry: shouldRetryFrameworksHls,
            },
          },
        },
        fragLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 15_000,
            maxLoadTimeMs: 20_000,
            timeoutRetry: {
              maxNumRetry: 3,
              retryDelayMs: 1000,
              maxRetryDelayMs: 8000,
              backoff: "exponential",
              shouldRetry: shouldRetryFrameworksHls,
            },
            errorRetry: {
              maxNumRetry: 3,
              retryDelayMs: 1000,
              maxRetryDelayMs: 8000,
              backoff: "exponential",
              shouldRetry: shouldRetryFrameworksHls,
            },
          },
        },
      },
      ...(gatewayUrl ? { gatewayUrl } : {}),
      ...(viewerJwt
        ? {
            playbackAuth: {
              token: viewerJwt,
              transport: authTransport,
            },
          }
        : {}),
    }),
    [autoplay, muted, resolvedMode, resolvedForcePlayer, gatewayUrl, viewerJwt, authTransport],
  );

  const handleStateChange = useCallback(
    (nextState: PlayerState, context?: PlayerStateContext) => {
      setPlayerState(nextState);
      if (ERROR_STATES.has(nextState)) {
        setErrorDetail(
          context?.error ??
            context?.reason ??
            "The stream could not be opened. Please retry to start a fresh session.",
        );
      } else {
        setErrorDetail(null);
      }
      onStateChange?.(nextState, context);
    },
    [onStateChange],
  );

  const handleRetry = useCallback(() => {
    setErrorDetail(null);
    if (onRetry) {
      onRetry();
      return;
    }
    void controllerRef.current?.retry?.();
  }, [onRetry]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let attachedVideo: HTMLVideoElement | null = null;

    const handleVideoPlay = () => {
      onPlay?.();
    };

    const handleVideoTimeUpdate = (event: Event) => {
      const video = event.currentTarget as HTMLVideoElement;
      onTimeUpdate?.(video.currentTime, video);
    };

    const attach = (video: HTMLVideoElement | null) => {
      if (attachedVideo === video) return;
      if (attachedVideo) {
        attachedVideo.removeEventListener("play", handleVideoPlay);
        attachedVideo.removeEventListener("timeupdate", handleVideoTimeUpdate);
      }
      attachedVideo = video;
      onVideoElementChange?.(video);
      if (video) {
        video.addEventListener("play", handleVideoPlay);
        video.addEventListener("timeupdate", handleVideoTimeUpdate);
      }
    };

    const syncVideo = () => {
      const controllerVideo = controllerRef.current?.getVideoElement?.() ?? null;
      const domVideo = container.querySelector("video");
      attach(controllerVideo ?? domVideo);
    };

    syncVideo();

    const observer = new MutationObserver(() => {
      syncVideo();
    });
    observer.observe(container, { childList: true, subtree: true });

    return () => {
      observer.disconnect();
      attach(null);
    };
  }, [contentId, viewerJwt, onPlay, onTimeUpdate, onVideoElementChange]);

  const hasFatalState = ERROR_STATES.has(playerState);

  return (
    <div
      ref={containerRef}
      data-testid="creative-frameworks-player"
      data-player-state={playerState}
      className={cn(
        "relative aspect-video w-full overflow-hidden rounded-lg bg-black",
        className,
      )}
    >
      <Player
        ref={controllerRef}
        contentId={contentId}
        contentType={contentType}
        endpoints={endpoints}
        thumbnailUrl={thumbnailUrl ?? null}
        options={playerOptions}
        onStateChange={handleStateChange}
      />

      {overlayChildren}

      {hasFatalState ? (
        <div
          role="alert"
          className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-black/80 p-6 text-center backdrop-blur-sm"
        >
          <p className="text-base font-semibold text-white">Unable to play this video</p>
          <p className="max-w-md text-sm text-gray-300">
            {errorDetail ?? "The stream could not be loaded. Please try again."}
          </p>
          <Button type="button" variant="outline" onClick={handleRetry}>
            Retry playback
          </Button>
        </div>
      ) : null}
    </div>
  );
}
