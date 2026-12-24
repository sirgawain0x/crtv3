"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Pause, Play, Volume2, VolumeX } from "lucide-react";
import {
  HERO_NAME,
  HERO_DESCRIPTION,
  HERO_BUTTONS,
  HERO_VIDEO_TITLE,
  LIVEPEER_HERO_PLAYBACK_ID,
} from "../../context/context";
import { Src } from "@livepeer/react";
import { HeroPlayer } from "../Player/HeroPlayer";
import { PlayerLoading } from "../Player/Player";
import { CreativeFrameworksPlayer } from "../Player/CreativeFrameworksPlayer";
import { CreativeBrandOverlay } from "../Player/CreativeBrandOverlay";
import { getHeroPlaybackSource } from "../../lib/hooks/livepeer/useHeroPlaybackSource";
import {
  fetchFrameworksPlaybackSession,
  type FrameworksPlaybackSession,
} from "@/lib/video-provider/frameworks/playback-session";
import { useVideo } from "@/context/VideoContext";
import { safelyPauseVideo } from "@/lib/utils/video-controls";
import { logger } from "@/lib/utils/logger";

type HeroSectionProps = {
  videoProvider?: "livepeer" | "frameworks";
};

function FrameworksHeroPlayer({
  session,
  onRetry,
}: {
  session: FrameworksPlaybackSession;
  onRetry: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cleanupListenersRef = useRef<(() => void) | null>(null);
  const fadeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [isPlaying, setIsPlaying] = useState(true);
  const [isMuted, setIsMuted] = useState(true);
  const { currentPlayingId, setCurrentPlayingId } = useVideo();
  const playerId = useRef(`hero-fw-${Math.random().toString(36).slice(2, 9)}`).current;

  const resetFadeTimeout = useCallback(() => {
    if (fadeTimeoutRef.current) {
      clearTimeout(fadeTimeoutRef.current);
    }
    setControlsVisible(true);
    fadeTimeoutRef.current = setTimeout(() => {
      setControlsVisible(false);
    }, 2500);
  }, []);

  useEffect(() => {
    resetFadeTimeout();
    return () => {
      if (fadeTimeoutRef.current) {
        clearTimeout(fadeTimeoutRef.current);
      }
    };
  }, [resetFadeTimeout, session.contentId]);

  useEffect(() => {
    if (currentPlayingId && currentPlayingId !== playerId) {
      const video = videoRef.current;
      if (video && !video.paused) {
        void safelyPauseVideo(video);
      }
    }
  }, [currentPlayingId, playerId]);

  const handleVideoElementChange = useCallback(
    (video: HTMLVideoElement | null) => {
      cleanupListenersRef.current?.();
      cleanupListenersRef.current = null;
      videoRef.current = video;
      if (!video) return;

      video.playsInline = true;

      const syncState = () => {
        setIsPlaying(!video.paused && !video.ended);
        setIsMuted(video.muted || video.volume === 0);
      };

      syncState();
      video.addEventListener("play", syncState);
      video.addEventListener("pause", syncState);
      video.addEventListener("volumechange", syncState);
      video.addEventListener("ended", syncState);

      cleanupListenersRef.current = () => {
        video.removeEventListener("play", syncState);
        video.removeEventListener("pause", syncState);
        video.removeEventListener("volumechange", syncState);
        video.removeEventListener("ended", syncState);
      };
    },
    [],
  );

  useEffect(() => {
    return () => {
      cleanupListenersRef.current?.();
      cleanupListenersRef.current = null;
    };
  }, []);

  const handleTogglePlay = useCallback(() => {
    resetFadeTimeout();
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      void video.play().catch((err) => {
        logger.warn("Hero video play failed:", err);
      });
    } else {
      void safelyPauseVideo(video);
    }
  }, [resetFadeTimeout]);

  const handleToggleMute = useCallback(() => {
    resetFadeTimeout();
    const video = videoRef.current;
    if (!video) return;
    const nextMuted = !(video.muted || video.volume === 0);
    video.muted = nextMuted;
    if (!nextMuted && video.volume === 0) {
      video.volume = 1;
    }
    setIsMuted(nextMuted);
  }, [resetFadeTimeout]);

  return (
    <div
      className="relative touch-none"
      onMouseMove={resetFadeTimeout}
      onMouseEnter={() => setControlsVisible(true)}
      onTouchStart={resetFadeTimeout}
    >
      <CreativeFrameworksPlayer
        contentId={session.contentId}
        contentType="vod"
        viewerJwt={session.viewerJwt}
        autoplay
        muted
        controls={false}
        className="rounded-2xl"
        onPlay={() => {
          setIsPlaying(true);
          setCurrentPlayingId(playerId);
        }}
        onVideoElementChange={handleVideoElementChange}
        autoRetry={false}
        onRetry={onRetry}
        overlayChildren={
          <>
            <CreativeBrandOverlay />
            <div
              className={`pointer-events-none absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-black/40 transition-opacity duration-300 ${
                controlsVisible || !isPlaying ? "opacity-100" : "opacity-0"
              }`}
            />
            <div
              className={`absolute inset-0 z-30 flex items-center justify-center transition-opacity duration-300 ${
                controlsVisible || !isPlaying
                  ? "opacity-100"
                  : "pointer-events-none opacity-0"
              }`}
            >
              <div className="flex items-center gap-6">
                <button
                  type="button"
                  onClick={handleTogglePlay}
                  aria-label={isPlaying ? "Pause hero video" : "Play hero video"}
                  className="flex h-16 w-16 cursor-pointer items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm transition hover:scale-105 hover:bg-black/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  {isPlaying ? (
                    <Pause className="h-8 w-8 fill-current" aria-hidden />
                  ) : (
                    <Play className="ml-1 h-8 w-8 fill-current" aria-hidden />
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleToggleMute}
                  aria-label={isMuted ? "Unmute hero video" : "Mute hero video"}
                  className="flex h-14 w-14 cursor-pointer items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm transition hover:scale-105 hover:bg-black/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  {isMuted ? (
                    <VolumeX className="h-7 w-7" aria-hidden />
                  ) : (
                    <Volume2 className="h-7 w-7" aria-hidden />
                  )}
                </button>
              </div>
            </div>
          </>
        }
      />
    </div>
  );
}

const HeroSection: React.FC<HeroSectionProps> = ({ videoProvider }) => {
  const useFrameworks = videoProvider === "frameworks";
  const [src, setSrc] = useState<Src[] | null>(null);
  const [heroPlaybackId, setHeroPlaybackId] = useState<string | undefined>(
    undefined,
  );
  const [frameworksSession, setFrameworksSession] =
    useState<FrameworksPlaybackSession | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [playRequest, setPlayRequest] = useState(0);

  useEffect(() => {
    if (!playRequest) return;
    let isMounted = true;
    const abortController = new AbortController();
    const signal = abortController.signal;

    const fetchSource = async () => {
      if (!isMounted) return;
      setLoading(true);
      setError(null);

      try {
        if (useFrameworks) {
          const session = await fetchFrameworksPlaybackSession(
            LIVEPEER_HERO_PLAYBACK_ID,
            { signal },
          );
          if (!isMounted || signal.aborted) return;
          setFrameworksSession(session);
          setSrc(null);
          setHeroPlaybackId(session.contentId);
          return;
        }

        const playbackSource = await getHeroPlaybackSource();
        if (!isMounted || signal.aborted) return;

        const hasSource =
          playbackSource != null &&
          Array.isArray(playbackSource.src) &&
          playbackSource.src.length > 0;
        setSrc(hasSource ? playbackSource.src : null);
        setHeroPlaybackId(hasSource ? playbackSource.playbackId : undefined);
        if (!hasSource) {
          setError("No video source available.");
        }
      } catch (err) {
        if (!isMounted || signal.aborted) return;

        if (
          err instanceof Error &&
          (err.name === "AbortError" ||
            err.message.includes("aborted") ||
            err.message.includes("signal is aborted"))
        ) {
          logger.warn("Hero video fetch was aborted:", err.message);
          return;
        }

        logger.error("Error fetching playback source:", err);
        setError("Failed to load video.");
      } finally {
        if (isMounted && !signal.aborted) {
          setLoading(false);
        }
      }
    };

    void fetchSource();

    return () => {
      isMounted = false;
      abortController.abort();
    };
  }, [useFrameworks, playRequest]);

  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 md:py-18">
      <div className="flex flex-col-reverse items-center justify-between md:flex-row">
        <div className="mt-8 flex-1 space-y-5 md:mt-0 md:space-y-10 text-center md:text-left">
          <h1
            className={
              "text-[clamp(2.25rem,6.5vw,2.75rem)] font-bold leading-tight text-gray-900 " +
              "dark:text-white sm:text-[clamp(2.5rem,5vw,3rem)] " +
              "md:text-[clamp(1.75rem,2.6vw,2.25rem)] lg:text-[clamp(2.5rem,2.6vw,3.5rem)]"
            }
          >
            <span className="block text-orange-600 md:inline">
              {HERO_NAME.first}
            </span>
            <span
              className={
                "block text-orange-600 md:inline md:before:inline md:before:whitespace-pre md:before:content-['_']"
              }
            >
              {HERO_NAME.second}
            </span>
            <span
              className={
                "block md:inline md:before:inline md:before:whitespace-pre md:before:content-['_']"
              }
            >
              <span className="relative inline-block text-gray-900 dark:text-white">
                <span
                  className="absolute left-0 bottom-[0.12em] -z-10 h-[0.28em] w-full bg-orange-500"
                  aria-hidden="true"
                />
                {HERO_NAME.third}
              </span>
            </span>
          </h1>
          <p className="text-lg text-gray-800 dark:text-gray-200 md:text-xl">
            {HERO_DESCRIPTION}
          </p>
          <div
            className={
              "flex flex-col items-center gap-4 sm:flex-row sm:flex-wrap sm:justify-center " +
              "md:justify-start md:gap-x-4 lg:gap-x-6"
            }
          >
            <Link
              href={HERO_BUTTONS.primary.href}
              className={
                "whitespace-nowrap rounded-full bg-pink-600 px-5 py-2 text-base font-semibold text-white " +
                "transition duration-200 hover:bg-pink-700 lg:px-6 lg:py-3 lg:text-lg"
              }
            >
              {HERO_BUTTONS.primary.text}
            </Link>
            <Link
              href={HERO_BUTTONS.secondary.href}
              className={
                "whitespace-nowrap rounded-full border-2 border-gray-900 px-5 py-2 text-base font-semibold " +
                "text-gray-900 transition duration-200 hover:bg-gray-900 hover:text-white " +
                "dark:border-white dark:text-white dark:hover:bg-white dark:hover:text-gray-900 " +
                "lg:px-6 lg:py-3 lg:text-lg"
              }
            >
              {HERO_BUTTONS.secondary.text}
            </Link>
          </div>
        </div>
        <div className="w-full md:ml-8 md:flex-1">
          <div className="relative w-full overflow-hidden rounded-2xl bg-black shadow-2xl">
            {!playRequest ? (
              <button
                type="button"
                aria-label="Play hero video"
                onClick={() => setPlayRequest(1)}
                className="group flex aspect-video w-full items-center justify-center bg-cover bg-center focus-visible:outline focus-visible:outline-4 focus-visible:-outline-offset-4 focus-visible:outline-orange-500"
                style={{ backgroundImage: "url('/Creative_TV.png')" }}
              >
                <span className="rounded-full bg-orange-600 p-5 text-white shadow-lg transition-colors group-hover:bg-orange-700">
                  <Play className="h-8 w-8 fill-current" aria-hidden />
                </span>
              </button>
            ) : loading ? (
              <PlayerLoading title="Loading..." />
            ) : error ? (
              <div
                role="alert"
                className="flex aspect-video w-full flex-col items-center justify-center gap-3 bg-gray-900 p-6 text-center text-white"
              >
                <p className="text-base font-semibold">Unable to load hero video</p>
                <p className="max-w-md text-sm text-gray-300">{error}</p>
                <button
                  type="button"
                  onClick={() => setPlayRequest((n) => n + 1)}
                  className="rounded-md border border-white/25 px-4 py-2 text-sm font-medium text-white transition hover:bg-white/10"
                >
                  Retry
                </button>
              </div>
            ) : useFrameworks && frameworksSession ? (
              <FrameworksHeroPlayer
                session={frameworksSession}
                onRetry={() => setPlayRequest((n) => n + 1)}
              />
            ) : (
              <div className="relative touch-none">
                {src ? (
                  <HeroPlayer
                    src={src}
                    title={HERO_VIDEO_TITLE}
                    playbackId={heroPlaybackId}
                  />
                ) : (
                  <div className="text-center p-4 bg-red-100 rounded-lg">
                    No video source available.
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default HeroSection;

export const Blob = (props: React.SVGProps<SVGSVGElement>) => {
  return (
    <svg
      width={"100%"}
      viewBox="0 0 578 440"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d={
          "M239.184 439.443c-55.13-5.419-110.241-21.365-151.074-58.767C42.307 338.722-7.478 282.729.938 " +
          "221.217c8.433-61.644 78.896-91.048 126.871-130.712 34.337-28.388 70.198-51.348 112.004-66.78C282.34 8.024 " +
          "325.382-3.369 370.518.904c54.019 5.115 112.774 10.886 150.881 49.482 39.916 40.427 49.421 100.753 53.385 " +
          "157.402 4.13 59.015 11.255 128.44-30.444 170.44-41.383 41.683-111.6 19.106-169.213 30.663-46.68 9.364-88.56 " +
          "35.21-135.943 30.551z"
        }
        fill="currentColor"
      />
    </svg>
  );
};
