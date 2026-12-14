"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Player, PlayerManager } from "@livepeer-frameworks/player-react";
import "@livepeer-frameworks/player-react/player.css";
import { installAndroidHlsJsCompat } from "@/lib/video-provider/frameworks/android-player-compat";

// Runtime fix for the SDK's blanket Android hls.js rejection (see module
// docs). Installed at module load so it precedes the first selection; the
// installer is a safe no-op off modern Android.
try {
  installAndroidHlsJsCompat(PlayerManager);
} catch {
  /* never break module load for compat install */
}
import type {
  ContentEndpoints,
  PlaybackMode,
  PlayerController,
  PlayerOptions,
  PlayerProps,
  PlayerState,
  PlayerStateContext,
} from "@livepeer-frameworks/player-react";
import { Loader2, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  buildWeakSignalHlsConfig,
  isWeakSignalError,
  WEAK_SIGNAL_MESSAGE,
} from "@/lib/video-provider/frameworks/hls-startup";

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
  controls?: boolean;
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

export function shouldRetryFrameworksHls(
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
  if (status === 0) return true;
  if (status === undefined) return true;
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
  controls = true,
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
  const videoElementRef = useRef<HTMLVideoElement | null>(null);
  const playDispatchedForAttemptRef = useRef(false);
  const autoRetriedRef = useRef(false);
  const [playerState, setPlayerState] = useState<PlayerState>("booting");
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [hasStarted, setHasStarted] = useState(false);
  const [hasEnded, setHasEnded] = useState(false);
  const [playRequested, setPlayRequested] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [autoRetrying, setAutoRetrying] = useState(false);
  const [posterLoaded, setPosterLoaded] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const [posterUrl, setPosterUrl] = useState(thumbnailUrl);

  // Reset loading state during render — not in an effect — so a cached image
  // firing onLoad before passive effects run can't get stuck on the skeleton.
  if (posterUrl !== thumbnailUrl) {
    setPosterUrl(thumbnailUrl);
    setPosterLoaded(false);
    setPosterFailed(false);
  }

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

  // The Network Information API is missing on iPhones; the helper falls
  // back to a modest 1 Mbps start estimate in that case.
  const downlinkMbps =
    typeof navigator === "undefined"
      ? undefined
      : (navigator as Navigator & { connection?: { downlink?: number } })
          .connection?.downlink;

  const playerOptions = useMemo<Partial<PlayerOptions>>(
    () => ({
      autoplay,
      muted,
      controls,
      animatePreroll: false,
      playbackMode: resolvedMode,
      ...(resolvedForcePlayer ? { forcePlayer: resolvedForcePlayer } : {}),
      hlsConfig: {
        // Legacy keys the SDK's startup watchdog reads (it ignores the load
        // policies below and otherwise gives up after 10 seconds), plus a
        // connection-aware start estimate instead of the 5 Mbps default.
        ...buildWeakSignalHlsConfig(downlinkMbps),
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
    [autoplay, muted, controls, resolvedMode, resolvedForcePlayer, gatewayUrl, viewerJwt, authTransport, downlinkMbps],
  );

  const invokeRetry = useCallback(() => {
    if (onRetry) {
      onRetry();
      return;
    }
    void controllerRef.current?.retry?.();
  }, [onRetry]);

  const handleStateChange = useCallback(
    (nextState: PlayerState, context?: PlayerStateContext) => {
      setPlayerState(nextState);
      if (nextState === "playing") {
        setHasStarted(true);
        setHasEnded(false);
        setPlayRequested(false);
      }
      if (ERROR_STATES.has(nextState)) {
        setPlayRequested(false);
        // Slow links often fail once while the session warms up: retry a
        // single time behind a "retrying" notice before showing the fatal UI.
        if (!autoRetriedRef.current) {
          autoRetriedRef.current = true;
          setAutoRetrying(true);
          invokeRetry();
        } else {
          setAutoRetrying(false);
          setErrorDetail(
            context?.error ??
              context?.reason ??
              "The stream could not be opened. Please retry to start a fresh session.",
          );
        }
      } else {
        setAutoRetrying(false);
        setErrorDetail(null);
      }
      onStateChange?.(nextState, context);
    },
    [onStateChange, invokeRetry],
  );

  const attemptPlay = useCallback(() => {
    let playPromise: unknown;
    try {
      const controller = controllerRef.current;
      if (controller?.play) {
        playPromise = controller.play();
      } else {
        const video = videoElementRef.current;
        if (!video?.play) return false;
        playPromise = video.play();
      }
    } catch {
      return false;
    }
    // A rejected play() (autoplay policy, player not ready yet) must not latch
    // the dispatched flag or leave the spinner on: release both so the queued
    // effect can retry on the next state change and the user can click again.
    void Promise.resolve(playPromise).then(
      () => {},
      () => {
        playDispatchedForAttemptRef.current = false;
        setPlayRequested(false);
      },
    );
    return true;
  }, []);

  const handleCenterPlayClick = useCallback(() => {
    setPlayRequested(true);
    // Keep hasEnded until playback actually restarts (playing state / video
    // play event clears it). Clearing it here would unmount the Replay button
    // and make the queued-play effect exit early before playback resumes.
    if (videoReady || playerState === "paused" || playerState === "ended") {
      playDispatchedForAttemptRef.current = attemptPlay();
    } else {
      playDispatchedForAttemptRef.current = false;
    }
  }, [attemptPlay, playerState, videoReady]);

  useEffect(() => {
    playDispatchedForAttemptRef.current = false;
    autoRetriedRef.current = false;
    setHasStarted(false);
    setHasEnded(false);
    setPlayRequested(false);
    setAutoRetrying(false);
    setVideoReady(Boolean(videoElementRef.current));
  }, [contentId, viewerJwt]);

  useEffect(() => {
    if (!playRequested || (hasStarted && !hasEnded) || ERROR_STATES.has(playerState)) {
      playDispatchedForAttemptRef.current = false;
      return;
    }
    if (
      !playDispatchedForAttemptRef.current &&
      (videoReady || playerState === "paused" || playerState === "ended")
    ) {
      playDispatchedForAttemptRef.current = attemptPlay();
    }
  }, [playRequested, hasStarted, hasEnded, playerState, videoReady, attemptPlay]);

  const handleRetry = useCallback(() => {
    setErrorDetail(null);
    setPlayRequested(false);
    setHasStarted(false);
    setHasEnded(false);
    setAutoRetrying(false);
    invokeRetry();
  }, [invokeRetry]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let attachedVideo: HTMLVideoElement | null = null;

    const handleVideoPlay = () => {
      setHasStarted(true);
      setHasEnded(false);
      setPlayRequested(false);
      onPlay?.();
    };

    const handleVideoEnded = () => {
      setHasEnded(true);
      setPlayRequested(false);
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
        attachedVideo.removeEventListener("ended", handleVideoEnded);
      }
      attachedVideo = video;
      videoElementRef.current = video;
      setVideoReady(Boolean(video));
      onVideoElementChange?.(video);
      if (video) {
        video.addEventListener("play", handleVideoPlay);
        video.addEventListener("timeupdate", handleVideoTimeUpdate);
        video.addEventListener("ended", handleVideoEnded);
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
  const displayError =
    errorDetail && isWeakSignalError(errorDetail)
      ? WEAK_SIGNAL_MESSAGE
      : (errorDetail ?? "The stream could not be loaded. Please try again.");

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

      {/* Keep the crisp thumbnail visible until the user hits Play and playback actually starts,
          preventing the FrameWorks SDK from swapping in a low-res/blurred initial video frame. */}
      {!autoplay && !hasStarted && !hasFatalState && thumbnailUrl && !posterFailed ? (
        <div
          className="pointer-events-none absolute inset-0 z-10 overflow-hidden bg-black"
          aria-hidden="true"
        >
          {!posterLoaded ? (
            <Skeleton className="absolute inset-0 h-full w-full rounded-none" />
          ) : null}
          <img
            src={thumbnailUrl}
            alt=""
            onLoad={() => setPosterLoaded(true)}
            onError={() => setPosterFailed(true)}
            className={cn(
              "h-full w-full object-cover transition-opacity duration-300",
              posterLoaded ? "opacity-100" : "opacity-0",
            )}
          />
        </div>
      ) : null}

      {!autoplay && (!hasStarted || hasEnded) && !hasFatalState ? (
        <div className="pointer-events-none absolute inset-x-0 top-0 bottom-14 z-20 flex items-center justify-center">
          <button
            type="button"
            onClick={handleCenterPlayClick}
            aria-label={hasEnded ? "Replay video" : "Play video"}
            className="pointer-events-auto flex h-16 w-16 items-center justify-center rounded-full bg-black/70 text-white shadow-2xl ring-1 ring-white/25 backdrop-blur-sm transition-transform hover:scale-105 hover:bg-black/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white sm:h-20 sm:w-20"
          >
            {playRequested && (!hasStarted || hasEnded) ? (
              <Loader2 className="h-8 w-8 animate-spin" aria-hidden />
            ) : (
              <Play className="ml-1 h-8 w-8 fill-current" aria-hidden />
            )}
          </button>
        </div>
      ) : null}

      {hasFatalState && autoRetrying ? (
        <div
          role="status"
          className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-black/80 p-6 text-center backdrop-blur-sm"
        >
          <Loader2 className="h-8 w-8 animate-spin text-white" aria-hidden />
          <p className="text-base font-semibold text-white">
            Weak connection — retrying…
          </p>
        </div>
      ) : null}

      {hasFatalState && !autoRetrying ? (
        <div
          role="alert"
          className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-black/80 p-6 text-center backdrop-blur-sm"
        >
          <p className="text-base font-semibold text-white">Unable to play this video</p>
          <p className="max-w-md text-sm text-gray-300">{displayError}</p>
          <Button type="button" variant="outline" onClick={handleRetry}>
            Retry playback
          </Button>
        </div>
      ) : null}
    </div>
  );
}
