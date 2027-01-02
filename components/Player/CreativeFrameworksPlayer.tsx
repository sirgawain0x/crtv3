"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Player, PlayerManager } from "@livepeer-frameworks/player-react";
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
import { Loader2, Play, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { installAndroidHlsJsCompat } from "@/lib/video-provider/frameworks/android-player-compat";
import {
  installFrameworksHlsConfig,
  isNonRetryableFrameworksError,
  isWeakSignalError,
  WEAK_SIGNAL_MESSAGE,
} from "@/lib/video-provider/frameworks/hls-startup";

// Runtime fixes for the SDK's blanket Android hls.js rejection and
// stripped hlsConfig option (see module docs). Installed at module load so they
// precede the first selection; safe no-ops off-browser or if unavailable.
try {
  installAndroidHlsJsCompat(PlayerManager);
} catch {
  /* never break module load for compat install */
}
try {
  installFrameworksHlsConfig(PlayerManager);
} catch {
  /* never break module load for hls config install */
}

export { shouldRetryFrameworksHls } from "@/lib/video-provider/frameworks/hls-startup";

export type FrameworksContentType = NonNullable<PlayerProps["contentType"]>;

export type CreativeFrameworksPlayerProps = {
  contentId: string;
  contentType?: FrameworksContentType;
  viewerJwt?: string | null;
  thumbnailUrl?: string | null;
  gatewayUrl?: string;
  endpoints?: ContentEndpoints;
  autoplay?: boolean;
  playOnMount?: boolean;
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
  autoRetry?: boolean;
  onRetry?: () => void;
  overlayChildren?: React.ReactNode;
};

const ERROR_STATES = new Set<PlayerState>(["gateway_error", "no_endpoint", "error"]);

export function CreativeFrameworksPlayer({
  contentId,
  contentType = "vod",
  viewerJwt,
  thumbnailUrl,
  gatewayUrl,
  endpoints,
  autoplay = false,
  playOnMount = false,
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
  autoRetry = true,
  onRetry,
  overlayChildren,
}: CreativeFrameworksPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<PlayerController | null>(null);
  const videoElementRef = useRef<HTMLVideoElement | null>(null);
  const playDispatchedForAttemptRef = useRef(false);
  const autoRetriedRef = useRef(false);
  const bufferingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [playerState, setPlayerState] = useState<PlayerState>("booting");
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [hasStarted, setHasStarted] = useState(false);
  const [hasEnded, setHasEnded] = useState(false);
  const [playRequested, setPlayRequested] = useState(() => playOnMount);
  const [videoReady, setVideoReady] = useState(false);
  const [autoRetrying, setAutoRetrying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [isMuted, setIsMuted] = useState(() => Boolean(muted || playOnMount));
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

  const playerOptions = useMemo<Partial<PlayerOptions>>(
    () => ({
      autoplay,
      muted: playOnMount ? true : muted,
      controls,
      animatePreroll: false,
      playbackMode: resolvedMode,
      ...(resolvedForcePlayer ? { forcePlayer: resolvedForcePlayer } : {}),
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
    [autoplay, muted, playOnMount, controls, resolvedMode, resolvedForcePlayer, gatewayUrl, viewerJwt, authTransport],
  );

  const handleStateChange = useCallback(
    (nextState: PlayerState, context?: PlayerStateContext) => {
      setPlayerState(nextState);
      if (nextState === "playing") {
        autoRetriedRef.current = false;
        setHasStarted(true);
        setHasEnded(false);
        setPlayRequested(false);
      }
      if (ERROR_STATES.has(nextState)) {
        setPlayRequested(false);
        const detail =
          context?.error ??
          context?.reason ??
          controllerRef.current?.getError?.() ??
          null;
        const isGatewayFailure =
          nextState === "gateway_error" || nextState === "no_endpoint";
        const inPlaceRetry =
          isGatewayFailure && typeof controllerRef.current?.reload === "function"
            ? () => controllerRef.current?.reload?.()
            : typeof controllerRef.current?.retry === "function"
              ? () => controllerRef.current?.retry?.()
              : null;
        // Slow links often fail once while the session warms up: retry a
        // single time in-place behind a "retrying" notice before showing the fatal UI.
        // Never invoke parent onRetry() here (parents unmount/re-fetch JWT and would loop).
        if (
          autoRetry &&
          !autoRetriedRef.current &&
          !isNonRetryableFrameworksError(detail) &&
          inPlaceRetry
        ) {
          autoRetriedRef.current = true;
          setAutoRetrying(true);
          void inPlaceRetry();
        } else {
          autoRetriedRef.current = true;
          setAutoRetrying(false);
          setErrorDetail(detail);
        }
      } else {
        setAutoRetrying(false);
        setErrorDetail(null);
      }
      onStateChange?.(nextState, context);
    },
    [onStateChange, autoRetry],
  );

  const attemptPlay = useCallback(
    (allowMutedFallback = false) => {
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
        (err: unknown) => {
          const isAutoplayBlocked =
            typeof DOMException !== "undefined" &&
            err instanceof DOMException &&
            err.name === "NotAllowedError";
          if (allowMutedFallback && !muted && isAutoplayBlocked) {
            const video = videoElementRef.current;
            if (video) {
              video.muted = true;
            }
            controllerRef.current?.setMuted?.(true);
            setIsMuted(true);
            try {
              const fallbackPromise = controllerRef.current?.play
                ? controllerRef.current.play()
                : videoElementRef.current?.play?.();
              if (fallbackPromise !== undefined) {
                void Promise.resolve(fallbackPromise).then(
                  () => {},
                  () => {
                    playDispatchedForAttemptRef.current = false;
                    setPlayRequested(false);
                  },
                );
                return;
              }
            } catch {
              // Fall through to clear state below.
            }
          }
          playDispatchedForAttemptRef.current = false;
          setPlayRequested(false);
        },
      );
      return true;
    },
    [muted],
  );

  const handleCenterPlayClick = useCallback(() => {
    if (!muted && !playOnMount) {
      const video = videoElementRef.current;
      if (video) {
        video.muted = false;
        if (video.volume === 0) {
          video.volume = 1;
        }
      }
      controllerRef.current?.setMuted?.(false);
      setIsMuted(false);
    }
    setPlayRequested(true);
    // Keep hasEnded until playback actually restarts (playing state / video
    // play event clears it). Clearing it here would unmount the Replay button
    // and make the queued-play effect exit early before playback resumes.
    if (videoReady || playerState === "paused" || playerState === "ended") {
      playDispatchedForAttemptRef.current = attemptPlay(false);
    } else {
      playDispatchedForAttemptRef.current = false;
    }
  }, [attemptPlay, muted, playOnMount, playerState, videoReady]);

  useEffect(() => {
    autoRetriedRef.current = false;
  }, [contentId]);

  useEffect(() => {
    playDispatchedForAttemptRef.current = false;
    if (bufferingTimerRef.current) {
      clearTimeout(bufferingTimerRef.current);
      bufferingTimerRef.current = null;
    }
    setHasStarted(false);
    setHasEnded(false);
    setPlayRequested(playOnMount);
    setAutoRetrying(false);
    setIsBuffering(false);
    setVideoReady(Boolean(videoElementRef.current));
  }, [contentId, viewerJwt, playOnMount]);

  useEffect(() => {
    if (!playRequested || (hasStarted && !hasEnded) || ERROR_STATES.has(playerState)) {
      playDispatchedForAttemptRef.current = false;
      return;
    }
    if (
      !playDispatchedForAttemptRef.current &&
      (videoReady || playerState === "paused" || playerState === "ended")
    ) {
      playDispatchedForAttemptRef.current = attemptPlay(true);
    }
  }, [playRequested, hasStarted, hasEnded, playerState, videoReady, attemptPlay]);

  const handleRetry = useCallback(() => {
    setErrorDetail(null);
    setPlayRequested(false);
    setHasStarted(false);
    setHasEnded(false);
    setAutoRetrying(false);
    if (onRetry) {
      onRetry();
      return;
    }
    if (
      (playerState === "gateway_error" || playerState === "no_endpoint") &&
      typeof controllerRef.current?.reload === "function"
    ) {
      void controllerRef.current.reload();
      return;
    }
    void controllerRef.current?.retry?.();
  }, [onRetry, playerState]);

  const handleUnmuteClick = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const video = videoElementRef.current;
    if (video) {
      video.muted = false;
      if (video.volume === 0) {
        video.volume = 1;
      }
    }
    controllerRef.current?.setMuted?.(false);
    setIsMuted(false);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let attachedVideo: HTMLVideoElement | null = null;

    const clearBuffering = () => {
      if (bufferingTimerRef.current) {
        clearTimeout(bufferingTimerRef.current);
        bufferingTimerRef.current = null;
      }
      setIsBuffering(false);
    };

    const startBufferingTimer = () => {
      if (bufferingTimerRef.current) {
        clearTimeout(bufferingTimerRef.current);
      }
      bufferingTimerRef.current = setTimeout(() => {
        bufferingTimerRef.current = null;
        setIsBuffering(true);
      }, 400);
    };

    const handleVideoPlay = (event: Event) => {
      const video = event.currentTarget as HTMLVideoElement;
      clearBuffering();
      setHasStarted(true);
      setHasEnded(false);
      setPlayRequested(false);
      setIsMuted(video.muted || video.volume === 0);
      onPlay?.();
    };

    const handleVideoEnded = () => {
      clearBuffering();
      setHasEnded(true);
      setPlayRequested(false);
    };

    const handleVideoVolumeChange = (event: Event) => {
      const video = event.currentTarget as HTMLVideoElement;
      setIsMuted(video.muted || video.volume === 0);
    };

    const handleVideoTimeUpdate = (event: Event) => {
      const video = event.currentTarget as HTMLVideoElement;
      onTimeUpdate?.(video.currentTime, video);
    };

    const attach = (video: HTMLVideoElement | null) => {
      if (attachedVideo === video) return;
      if (attachedVideo) {
        attachedVideo.removeEventListener("play", handleVideoPlay);
        attachedVideo.removeEventListener("playing", clearBuffering);
        attachedVideo.removeEventListener("canplay", clearBuffering);
        attachedVideo.removeEventListener("pause", clearBuffering);
        attachedVideo.removeEventListener("seeked", clearBuffering);
        attachedVideo.removeEventListener("waiting", startBufferingTimer);
        attachedVideo.removeEventListener("stalled", startBufferingTimer);
        attachedVideo.removeEventListener("volumechange", handleVideoVolumeChange);
        attachedVideo.removeEventListener("timeupdate", handleVideoTimeUpdate);
        attachedVideo.removeEventListener("ended", handleVideoEnded);
      }
      clearBuffering();
      attachedVideo = video;
      videoElementRef.current = video;
      setVideoReady(Boolean(video));
      onVideoElementChange?.(video);
      if (video) {
        setIsMuted(video.muted || video.volume === 0);
        video.addEventListener("play", handleVideoPlay);
        video.addEventListener("playing", clearBuffering);
        video.addEventListener("canplay", clearBuffering);
        video.addEventListener("pause", clearBuffering);
        video.addEventListener("seeked", clearBuffering);
        video.addEventListener("waiting", startBufferingTimer);
        video.addEventListener("stalled", startBufferingTimer);
        video.addEventListener("volumechange", handleVideoVolumeChange);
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

      {((autoplay && !hasStarted) || (hasStarted && isBuffering)) && !hasFatalState ? (
        <div
          role="status"
          aria-label="Loading video"
          className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center"
        >
          <div className="rounded-full bg-black/50 p-3">
            <Loader2 className="h-10 w-10 animate-spin text-white" aria-hidden />
          </div>
        </div>
      ) : null}

      {hasStarted && isMuted && !hasFatalState ? (
        <button
          type="button"
          onClick={handleUnmuteClick}
          aria-label="Tap to unmute"
          className="absolute right-3 top-3 z-30 flex items-center gap-1.5 rounded-full bg-black/60 px-3 py-1.5 text-xs font-medium text-white backdrop-blur-sm transition-colors hover:bg-black/80"
        >
          <VolumeX className="h-4 w-4 text-white" aria-hidden />
          Tap to unmute
        </button>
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
