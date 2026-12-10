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
import { Loader2, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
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

// --- TEMPORARY incident diagnostics (?fwdebug=1). Delete after the Android
// playback incident is resolved. Never records tokens or URL query strings.
type FrameworksDiagEntry = {
  t: string;
  state: string;
  context?: PlayerStateContext | null;
  videoError?: string | null;
  event?: string;
  detail?: string;
};

// TEMPORARY incident diagnostics: structural slice of the SDK's player
// instances, used to re-run the real compatibility verdict on-device.
type DiagRegisteredPlayer = {
  capability?: { shortname?: string };
  isBrowserSupported?: (mimeType: string, source: unknown, streamInfo: unknown) => unknown;
};

function diagTime(): string {
  try {
    return new Date().toISOString().slice(11, 23);
  } catch {
    return "?";
  }
}

function redactDiagValue(key: string, value: unknown): unknown {
  if (/jwt|token|auth|secret|key|sig|password/i.test(key)) return "[redacted]";
  if (typeof value === "string" && value.length > 1200) {
    return `${value.slice(0, 1200)}…`;
  }
  return value;
}

function summarizeEndpoint(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return "[unparseable-url]";
  }
}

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
  const [playerState, setPlayerState] = useState<PlayerState>("booting");
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [hasStarted, setHasStarted] = useState(false);
  const [hasEnded, setHasEnded] = useState(false);
  const [playRequested, setPlayRequested] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [posterLoaded, setPosterLoaded] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const [posterUrl, setPosterUrl] = useState(thumbnailUrl);
  // TEMPORARY incident diagnostics (see header comment). Render-time init
  // matches the posterUrl pattern above so the flag is stable for callbacks.
  const diagRef = useRef(false);
  if (!diagRef.current && typeof window !== "undefined") {
    diagRef.current = new URLSearchParams(window.location.search).has("fwdebug");
  }
  const [diagLog, setDiagLog] = useState<FrameworksDiagEntry[]>([]);
  const diagTracksLoggedRef = useRef(false);
  const [diagCaps, setDiagCaps] = useState<string | null>(null);
  const [diagHidden, setDiagHidden] = useState(false);
  const [diagCopied, setDiagCopied] = useState(false);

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
      muted,
      controls,
      animatePreroll: false,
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
    [autoplay, muted, controls, resolvedMode, resolvedForcePlayer, gatewayUrl, viewerJwt, authTransport],
  );

  const handleStateChange = useCallback(
    (nextState: PlayerState, context?: PlayerStateContext) => {
      if (diagRef.current) {
        const entry: FrameworksDiagEntry = {
          t: diagTime(),
          state: nextState,
          context: context
            ? { ...context, endpointUrl: summarizeEndpoint(context.endpointUrl) }
            : null,
        };
        if (ERROR_STATES.has(nextState)) {
          const video = videoElementRef.current;
          entry.detail = video
            ? `video rs=${video.readyState} ns=${video.networkState} err=${
                video.error ? `code=${video.error.code}` : "(none)"
              }`
            : "video=(none yet)";
        }
        setDiagLog((prev) => [...prev.slice(-29), entry]);
      }
      setPlayerState(nextState);
      if (nextState === "playing") {
        setHasStarted(true);
        setHasEnded(false);
        setPlayRequested(false);
      }
      if (ERROR_STATES.has(nextState)) {
        setPlayRequested(false);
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
    setHasStarted(false);
    setHasEnded(false);
    setPlayRequested(false);
    setVideoReady(Boolean(videoElementRef.current));
  }, [contentId, viewerJwt]);

  // TEMPORARY incident diagnostics: the React binding drops state context
  // (it calls onStateChange with the state only), so subscribe to the
  // controller's own events for the selected player and the real error text.
  useEffect(() => {
    if (!diagRef.current || typeof window === "undefined") return;
    const unsubs: Array<() => void> = [];
    let tries = 0;
    diagTracksLoggedRef.current = false;
    const timer = window.setInterval(() => {
      tries += 1;
      const controller = controllerRef.current as unknown as {
        on?: (event: string, cb: (payload: unknown) => void) => unknown;
        playerManager?: {
          lastStreamInfo?: { meta?: { tracks?: unknown } };
          getRegisteredPlayers?: () => DiagRegisteredPlayer[];
        };
      } | null;
      if (controller?.on) {
        for (const name of ["playerSelected", "error", "autoplayResult", "ready"]) {
          try {
            const off = controller.on(name, (payload: unknown) => {
              let detail: string;
              try {
                detail = JSON.stringify(payload, redactDiagValue)?.slice(0, 1200) ?? "(empty)";
              } catch {
                detail = "(unstringifiable)";
              }
              setDiagLog((prev) => [
                ...prev.slice(-29),
                { t: diagTime(), state: `(ev:${name})`, event: name, detail },
              ]);
              // The SDK's codec verdict runs against Mist track metadata that
              // no event carries, so snapshot it once for the codec readout.
              if (!diagTracksLoggedRef.current) {
                try {
                  const tracks = controller.playerManager?.lastStreamInfo?.meta?.tracks;
                  if (Array.isArray(tracks) && tracks.length > 0) {
                    diagTracksLoggedRef.current = true;
                    let tracksDetail = "(unstringifiable)";
                    try {
                      tracksDetail =
                        JSON.stringify(tracks, redactDiagValue)?.slice(0, 1200) ?? "(empty)";
                    } catch {
                      /* keep placeholder */
                    }
                    setDiagLog((prev) => [
                      ...prev.slice(-29),
                      { t: diagTime(), state: "(tracks)", detail: tracksDetail },
                    ]);
                  }
                } catch {
                  /* manager internals unavailable */
                }
              }
              // Re-run the served SDK's own compatibility verdict for each
              // candidate engine against the real source + stream metadata.
              if (name === "playerSelected") {
                try {
                  const mgr = controller.playerManager;
                  const players = mgr?.getRegisteredPlayers?.() ?? [];
                  const selected = (payload as { source?: { type?: string } } | null)?.source;
                  const mime = selected?.type;
                  const streamInfo = mgr?.lastStreamInfo;
                  for (const shortname of ["hlsjs", "videojs", "native"]) {
                    const impl = players.find((p) => p?.capability?.shortname === shortname);
                    if (!impl?.isBrowserSupported || !mime || !selected || !streamInfo) continue;
                    let verdict: string;
                    try {
                      verdict =
                        JSON.stringify(impl.isBrowserSupported(mime, selected, streamInfo)) ??
                        "(empty)";
                    } catch (err) {
                      verdict = `THREW:${err instanceof Error ? err.message : "?"}`;
                    }
                    setDiagLog((prev) => [
                      ...prev.slice(-29),
                      { t: diagTime(), state: "(verdict)", detail: `${shortname}=${verdict}` },
                    ]);
                  }
                } catch {
                  /* ignore verdict probe failures */
                }
              }
            });
            if (typeof off === "function") unsubs.push(off as () => void);
          } catch {
            /* ignore per-event subscribe failures */
          }
        }
        window.clearInterval(timer);
      } else if (tries >= 30) {
        window.clearInterval(timer);
        setDiagLog((prev) => [
          ...prev.slice(-29),
          { t: diagTime(), state: "(diag)", detail: "controller never exposed .on" },
        ]);
      }
    }, 400);
    return () => {
      window.clearInterval(timer);
      for (const off of unsubs) {
        try {
          off();
        } catch {
          /* ignore */
        }
      }
    };
  }, [contentId, viewerJwt]);

  // TEMPORARY incident diagnostics: capability snapshot, taken once.
  // Re-runs the exact probes the SDK's compatibility check depends on.
  useEffect(() => {
    if (!diagRef.current || typeof window === "undefined") return;
    try {
      const probe = document.createElement("video");
      const ua = navigator.userAgent;
      const androidMatch = /android\s(\d+)/i.exec(ua);
      const androidMajor = androidMatch ? parseInt(androidMatch[1], 10) : 0;
      const mse: typeof MediaSource | undefined =
        typeof MediaSource !== "undefined" ? MediaSource : undefined;
      const probeMse = (mime: string): string => {
        try {
          if (!mse || typeof mse.isTypeSupported !== "function") return "(no-mse-probe)";
          return mse.isTypeSupported(mime) ? "yes" : "no";
        } catch (err) {
          return `THREW:${err instanceof Error ? err.message : "?"}`;
        }
      };
      const probeCpt = (mime: string): string => {
        try {
          return probe.canPlayType(mime) || "(no)";
        } catch {
          return "(threw)";
        }
      };
      setDiagCaps(
        JSON.stringify({
          ua: ua.slice(0, 140),
          androidMajor,
          mediaSource: "MediaSource" in window,
          mseProbeFn: typeof mse?.isTypeSupported,
          managedMediaSource: "ManagedMediaSource" in window,
          nativeHls: probe.canPlayType("application/vnd.apple.mpegurl") || "(no)",
          mseAvcHigh: probeMse('video/mp4;codecs="avc1.640028"'),
          mseAvcBase: probeMse('video/mp4;codecs="avc1.42E01E"'),
          mseAac: probeMse('audio/mp4;codecs="mp4a.40.2"'),
          cptAvcHigh: probeCpt('video/mp4;codecs="avc1.640028"'),
          cptAac: probeCpt('audio/mp4;codecs="mp4a.40.2"'),
        }),
      );
    } catch {
      setDiagCaps("(caps probe failed)");
    }
  }, []);

  // TEMPORARY incident diagnostics: copy the redacted report for chat.
  const copyDiagReport = useCallback(() => {
    const payload = JSON.stringify(
      {
        contentId,
        forcePlayer: resolvedForcePlayer ?? "(auto)",
        mode: resolvedMode,
        caps: diagCaps,
        playerState,
        errorDetail,
        log: diagLog,
      },
      redactDiagValue,
      1,
    );
    try {
      void navigator.clipboard
        ?.writeText(payload)
        .then(
          () => setDiagCopied(true),
          () => {},
        )
        .finally(() => {
          window.setTimeout(() => setDiagCopied(false), 1500);
        });
    } catch {
      /* clipboard unavailable: the panel stays readable */
    }
  }, [contentId, resolvedForcePlayer, resolvedMode, diagCaps, playerState, errorDetail, diagLog]);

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
      setHasStarted(true);
      setHasEnded(false);
      setPlayRequested(false);
      onPlay?.();
    };

    const handleVideoEnded = () => {
      setHasEnded(true);
      setPlayRequested(false);
    };

    // TEMPORARY incident diagnostics: capture the media-element error, if any.
    const handleVideoError = () => {
      if (!diagRef.current) return;
      const mediaError = attachedVideo?.error;
      const detail = mediaError
        ? `code=${mediaError.code} message=${mediaError.message || "(none)"}`
        : "error event with empty video.error";
      setDiagLog((prev) => [
        ...prev.slice(-29),
        { t: diagTime(), state: "(video-element)", videoError: detail },
      ]);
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
        attachedVideo.removeEventListener("error", handleVideoError);
      }
      attachedVideo = video;
      videoElementRef.current = video;
      setVideoReady(Boolean(video));
      onVideoElementChange?.(video);
      if (video) {
        video.addEventListener("play", handleVideoPlay);
        video.addEventListener("timeupdate", handleVideoTimeUpdate);
        video.addEventListener("ended", handleVideoEnded);
        video.addEventListener("error", handleVideoError);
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

      {/* TEMPORARY incident diagnostics (?fwdebug=1). Delete with the diag code above. */}
      {diagRef.current && !diagHidden ? (
        <div
          data-testid="frameworks-diag-panel"
          className="absolute inset-x-0 bottom-0 z-50 max-h-[48%] overflow-auto bg-black/90 p-2 font-mono text-[10px] leading-snug text-lime-300"
        >
          <div className="mb-1 flex items-center gap-2">
            <span className="font-bold">
              FWDBG state={playerState} force={resolvedForcePlayer ?? "(auto)"} mode={resolvedMode}
            </span>
            <button
              type="button"
              onClick={copyDiagReport}
              className="ml-auto shrink-0 rounded bg-lime-900 px-2 py-0.5 text-lime-200"
            >
              {diagCopied ? "copied!" : "copy"}
            </button>
            <button
              type="button"
              onClick={() => setDiagHidden(true)}
              className="shrink-0 rounded bg-lime-900 px-2 py-0.5 text-lime-200"
            >
              hide
            </button>
          </div>
          <div className="break-all">caps={diagCaps ?? "(…)"}</div>
          {errorDetail ? <div className="break-all">error={errorDetail}</div> : null}
          {diagLog.map((entry, index) => (
            <div key={`${entry.t}-${index}`} className="break-all">
              [{entry.t}] {entry.state}
              {entry.context
                ? ` sel=${entry.context.selectedPlayer ?? "(none)"} proto=${entry.context.selectedProtocol ?? "(none)"} gw=${entry.context.gatewayStatus ?? "(none)"} err=${entry.context.error ?? entry.context.reason ?? "(none)"}`
                : ""}
              {entry.videoError ? ` videoError=${entry.videoError}` : ""}
              {entry.detail ? ` ${entry.detail}` : ""}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
