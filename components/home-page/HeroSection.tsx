"use client";
import React, { useEffect, useRef, useState } from "react";
import { Play } from "lucide-react";
import Link from "next/link";
import {
  HERO_NAME,
  HERO_DESCRIPTION,
  HERO_BUTTONS,
  HERO_VIDEO_TITLE,
} from "../../context/context";
import { useVideo } from "@/context/VideoContext";

const playerId = "creative-tv-intro";

function HeroSection() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const { currentPlayingId, setCurrentPlayingId } = useVideo();
  const [started, setStarted] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (currentPlayingId && currentPlayingId !== playerId) {
      videoRef.current?.pause();
    }
  }, [currentPlayingId]);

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
            <video
              ref={videoRef}
              className="block aspect-video w-full"
              aria-label={HERO_VIDEO_TITLE}
              poster="/Creative_TV.png"
              src="/creative-intro.mp4"
              preload="none"
              controls={started}
              playsInline
              onPlay={() => {
                setStarted(true);
                setCurrentPlayingId(playerId);
              }}
              onError={() => setFailed(true)}
            />
            {!started && !failed && (
              <button
                type="button"
                aria-label="Play hero video"
                className="absolute inset-0 flex items-center justify-center text-white"
                onClick={() => {
                  videoRef.current?.play().catch((error) => {
                    if (error.name !== "AbortError") setFailed(true);
                  });
                }}
              >
                <span className="rounded-full bg-orange-600 p-5 shadow-lg hover:bg-orange-700">
                  <Play className="h-8 w-8 fill-current" aria-hidden />
                </span>
              </button>
            )}
            {failed && (
              <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black text-white">
                Unable to load the intro.
                <button
                  type="button"
                  className="rounded-md border px-4 py-2"
                  onClick={() => {
                    setStarted(false);
                    setFailed(false);
                    videoRef.current?.load();
                  }}
                >
                  Retry
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default HeroSection;
