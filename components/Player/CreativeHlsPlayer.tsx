"use client";

import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import Hls, { type HlsConfig } from "hls.js";
import { Loader2, Play, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useVideo } from "@/context/VideoContext";
import { safelyPauseVideo } from "@/lib/utils/video-controls";
import {
  buildFrameworksHlsConfig,
  readDownlinkMbps,
} from "@/lib/video-provider/frameworks/hls-startup";

export type CreativeHlsPlayerProps = {
  hlsUrl: string;
  thumbnailUrl?: string | null;
  title?: string;
  autoplay?: boolean;
  playOnMount?: boolean;
  muted?: boolean;
  controls?: boolean;
  className?: string;
  assetId?: string;
  onPlay?: () => void;
  onTimeUpdate?: (currentTimeSeconds: number, video: HTMLVideoElement) => void;
  onVideoElementChange?: (video: HTMLVideoElement | null) => void;
  onRetry?: () => void;
  overlayChildren?: React.ReactNode;
};

export function CreativeHlsPlayer({
  hlsUrl,
  thumbnailUrl,
  title,
  autoplay = false,
  playOnMount = false,
  muted = false,
  controls = true,
  className,
  assetId,
  onPlay,
  onTimeUpdate,
  onVideoElementChange,
  onRetry,
  overlayChildren,
}: CreativeHlsPlayerProps) {
  const reactId = useId();
  const instanceId = assetId || `hls-${reactId}`;
  const { currentPlayingId, setCurrentPlayingId } = useVideo();

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const bufferingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [hasStarted, setHasStarted] = useState(false);
  const [hasEnded, setHasEnded] = useState(false);
  const [playRequested, setPlayRequested] = useState(() => Boolean(autoplay || playOnMount));
  const [isBuffering, setIsBuffering] = useState(false);
  const [isMuted, setIsMuted] = useState(() => Boolean(muted || autoplay || playOnMount));
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [posterLoaded, setPosterLoaded] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const [posterUrl, setPosterUrl] = useState(thumbnailUrl);

  // Reset poster loading state during render so cached images never stick on skeleton.
  if (posterUrl !== thumbnailUrl) {
    setPosterUrl(thumbnailUrl);
    setPosterLoaded(false);
    setPosterFailed(false);
  }

  const clearBuffering = useCallback(() => {
    if (bufferingTimerRef.current) {
      clearTimeout(bufferingTimerRef.current);
      bufferingTimerRef.current = null;
    }
    setIsBuffering(false);
  }, []);

  const attemptPlay = useCallback(
    async (allowMutedFallback: boolean) => {
      const video = videoRef.current;
      if (!video) return;
      try {
        await video.play();
      } catch (err) {
        const isAutoplayBlocked =
          typeof DOMException !== "undefined" &&
          err instanceof DOMException &&
          err.name === "NotAllowedError";
        if (allowMutedFallback && isAutoplayBlocked && !video.muted) {
          video.muted = true;
          setIsMuted(true);
          try {
            await video.play();
            return;
          } catch {
            // Fall through and let user click Play.
          }
        }
        setPlayRequested(false);
      }
    },
    [],
  );

  // Attach video element ref callback notification
  useEffect(() => {
    onVideoElementChange?.(videoRef.current);
    return () => {
      onVideoElementChange?.(null);
    };
  }, [onVideoElementChange]);

  // Reset state and wire hls.js or native HLS whenever hlsUrl or reloadNonce changes.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !hlsUrl) return;

    setHasStarted(false);
    setHasEnded(false);
    setErrorMessage(null);
    setIsBuffering(false);
    setPlayRequested(Boolean(autoplay || playOnMount));
    video.muted = Boolean(muted || autoplay || playOnMount);
    setIsMuted(video.muted || video.volume === 0);

    let destroyed = false;

    const cleanupMedia = () => {
      clearBuffering();
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      try {
        video.pause();
      } catch {
        // Ignore pause failures during teardown.
      }
      video.removeAttribute("src");
      try {
        video.load();
      } catch {
        // Ignore load() errors in minimal DOM environments.
      }
    };

    const startIfWanted = () => {
      if (destroyed) return;
      if (autoplay || playOnMount) {
        void attemptPlay(true);
      }
    };

    if (typeof Hls !== "undefined" && Hls.isSupported()) {
      const hls = new Hls(
        buildFrameworksHlsConfig(readDownlinkMbps(), { isVod: true }) as Partial<HlsConfig>,
      );
      hlsRef.current = hls;

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        startIfWanted();
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (destroyed || !data?.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
          return;
        }
        setPlayRequested(false);
        clearBuffering();
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          setErrorMessage("The stream could not be loaded. Please try again.");
        } else {
          setErrorMessage("Playback encountered an error. Please try again.");
        }
        hls.destroy();
        hlsRef.current = null;
      });

      hls.loadSource(hlsUrl);
      hls.attachMedia(video);
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = hlsUrl;
      const handleLoadedMetadata = () => {
        startIfWanted();
      };
      const handleNativeError = () => {
        if (destroyed) return;
        setPlayRequested(false);
        clearBuffering();
        setErrorMessage("The stream could not be loaded. Please try again.");
      };
      video.addEventListener("loadedmetadata", handleLoadedMetadata, { once: true });
      video.addEventListener("error", handleNativeError);
      return () => {
        destroyed = true;
        video.removeEventListener("loadedmetadata", handleLoadedMetadata);
        video.removeEventListener("error", handleNativeError);
        cleanupMedia();
      };
    } else {
      setErrorMessage("Your browser does not support HLS video playback.");
    }

    return () => {
      destroyed = true;
      cleanupMedia();
    };
  }, [hlsUrl, reloadNonce, autoplay, playOnMount, muted, attemptPlay, clearBuffering]);

  // Pause this player if another video starts playing.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (currentPlayingId && currentPlayingId !== instanceId && !video.paused) {
      void safelyPauseVideo(video);
    }
  }, [currentPlayingId, instanceId]);

  const handleVideoPlay = useCallback(() => {
    clearBuffering();
    setHasStarted(true);
    setHasEnded(false);
    setPlayRequested(false);
    setErrorMessage(null);
    const video = videoRef.current;
    if (video) {
      setIsMuted(video.muted || video.volume === 0);
    }
    setCurrentPlayingId(instanceId);
    onPlay?.();
  }, [clearBuffering, instanceId, onPlay, setCurrentPlayingId]);

  const handleVideoPause = useCallback(() => {
    if (currentPlayingId === instanceId) {
      setCurrentPlayingId("");
    }
  }, [currentPlayingId, instanceId, setCurrentPlayingId]);

  const handleVideoEnded = useCallback(() => {
    clearBuffering();
    setHasEnded(true);
    setPlayRequested(false);
  }, [clearBuffering]);

  const handleVideoVolumeChange = useCallback((e: React.SyntheticEvent<HTMLVideoElement>) => {
    const video = e.currentTarget;
    setIsMuted(video.muted || video.volume === 0);
  }, []);

  const handleVideoTimeUpdate = useCallback(
    (e: React.SyntheticEvent<HTMLVideoElement>) => {
      const video = e.currentTarget;
      onTimeUpdate?.(video.currentTime, video);
    },
    [onTimeUpdate],
  );

  const handleWaitingOrStalled = useCallback(() => {
    if (bufferingTimerRef.current) {
      clearTimeout(bufferingTimerRef.current);
    }
    bufferingTimerRef.current = setTimeout(() => {
      bufferingTimerRef.current = null;
      setIsBuffering(true);
    }, 400);
  }, []);

  const handleCenterPlayClick = useCallback(() => {
    const video = videoRef.current;
    if (video && !muted && !playOnMount && !autoplay) {
      video.muted = false;
      if (video.volume === 0) {
        video.volume = 1;
      }
      setIsMuted(false);
    }
    setPlayRequested(true);
    void attemptPlay(false);
  }, [attemptPlay, autoplay, muted, playOnMount]);

  const handleUnmuteClick = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const video = videoRef.current;
    if (video) {
      video.muted = false;
      if (video.volume === 0) {
        video.volume = 1;
      }
    }
    setIsMuted(false);
  }, []);

  const handleRetry = useCallback(() => {
    setErrorMessage(null);
    setHasStarted(false);
    setHasEnded(false);
    setPlayRequested(false);
    if (onRetry) {
      onRetry();
      return;
    }
    setReloadNonce((n) => n + 1);
  }, [onRetry]);

  const hasFatalState = Boolean(errorMessage);

  return (
    <div
      data-testid="creative-hls-player"
      className={cn(
        "relative aspect-video w-full overflow-hidden rounded-lg bg-black",
        className,
      )}
    >
      <video
        ref={videoRef}
        title={title}
        controls={controls && !hasFatalState}
        playsInline
        muted={muted || playOnMount || autoplay}
        className="h-full w-full object-contain"
        onPlay={handleVideoPlay}
        onPlaying={clearBuffering}
        onCanPlay={clearBuffering}
        onPause={handleVideoPause}
        onSeeked={clearBuffering}
        onWaiting={handleWaitingOrStalled}
        onStalled={handleWaitingOrStalled}
        onVolumeChange={handleVideoVolumeChange}
        onTimeUpdate={handleVideoTimeUpdate}
        onEnded={handleVideoEnded}
      />

      {overlayChildren}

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

      {hasFatalState ? (
        <div
          role="alert"
          className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-black/80 p-6 text-center backdrop-blur-sm"
        >
          <p className="text-base font-semibold text-white">Unable to play this video</p>
          <p className="max-w-md text-sm text-gray-300">{errorMessage}</p>
          <Button type="button" variant="outline" onClick={handleRetry}>
            Retry playback
          </Button>
        </div>
      ) : null}
    </div>
  );
}
