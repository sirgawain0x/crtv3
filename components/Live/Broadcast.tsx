"use client";
import { cn } from "@/lib/utils";
import * as React from "react";
import { useRef, useEffect, useState } from "react";
import type { StreamIngestDestination } from "@/lib/video-provider/ingest-types";
import { useBroadcast } from "@/hooks/useBroadcast";
import { toast } from "sonner";
import * as Popover from "@radix-ui/react-popover";
import {
  CheckIcon,
  ChevronDownIcon,
  XIcon,
  CopyIcon,
  Mic,
  MicOff,
  Video,
  VideoOff,
  Settings as SettingsIcon,
  MonitorUp,
  MonitorOff,
  Maximize,
  Minimize,
  Loader2,
  Square,
  Radio,
} from "lucide-react";

import { logger } from '@/lib/utils/logger';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { updateStream } from "@/services/streams";
import { useWalletAuth } from "@/lib/auth/useWalletAuth";
import { walletAuthHeadersToArgs } from "@/lib/auth/require-wallet";
import { parseStreamProxyFailure } from "@/lib/livepeer/stream-proxy-errors";
import { requestFinalizeStreamRecordings } from "@/lib/streams/finalize-stream-recordings-client";
import { getDetailPlaybackSource } from "@/lib/hooks/livepeer/useDetailPlaybackSources";
import { CreativeBrandOverlay } from "@/components/Player/CreativeBrandOverlay";
import { FloatingTipHearts } from "@/components/Live/FloatingTipHearts";

interface BroadcastProps {
  streamKey: string;
  streamId?: string | null;
  /** Playback id used for tip ledger / floating hearts (`stream:{playbackId}`). */
  playbackId?: string | null;
  creatorAddress: string;
  saveRecording?: boolean;
  recordingSettingsReady?: boolean;
  /** Called when stream-key heal returns fresh Livepeer credentials. */
  onCredentialsChange?: (creds: {
    streamKey: string;
    streamId: string;
    playbackId: string;
  }) => void;
}

export interface StreamProfile {
  name: string;
  width: number;
  height: number;
  bitrate: number;
  fps: number;
  fpsDen: number;
  quality: number;
  gop: string;
  profile: string;
}

export interface CreateStreamProxyParams {
  creatorAddress: string;
  legacyCreatorAddress?: string | null;
  name: string;
  profiles: StreamProfile[];
  record: boolean;
  playbackPolicy: any;
  multistream?: any;
  authHeaders: Record<string, string>;
}

export async function createStreamViaProxy(params: CreateStreamProxyParams) {
  const {
    creatorAddress,
    legacyCreatorAddress,
    name,
    profiles,
    record,
    playbackPolicy,
    authHeaders,
  } = params;
  const body: Record<string, unknown> = {
    creatorAddress,
    name,
    profiles,
    record,
    playbackPolicy,
  };
  if (legacyCreatorAddress) {
    body.legacyCreatorAddress = legacyCreatorAddress;
  }
  const res = await fetch("/api/livepeer/livepeer-proxy", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders },
    body: JSON.stringify(body),
  });
  if (res.status === 409) {
    const existing = (await res.clone().json()) as Record<string, unknown>;
    if (existing.code === "STREAM_EXISTS") {
      return {
        streamId: existing.streamId as string,
        playbackId: existing.playbackId as string,
        streamKey: existing.streamKey as string,
      };
    }
  }
  if (!res.ok) {
    throw await parseStreamProxyFailure(res);
  }
  return res.json();
}

export async function fetchStreamKeyForCreator(
  creatorAddress: string,
  authHeaders: Record<string, string>,
  legacyCreatorAddress?: string | null,
  options?: { forceReplace?: boolean },
) {
  const params = new URLSearchParams({ creatorAddress });
  if (legacyCreatorAddress) {
    params.set("legacyCreatorAddress", legacyCreatorAddress);
  }
  if (options?.forceReplace) {
    params.set("forceReplace", "1");
  }
  const res = await fetch(`/api/livepeer/stream-key?${params.toString()}`, {
    headers: authHeaders,
  });
  if (!res.ok) {
    throw await parseStreamProxyFailure(res);
  }
  return res.json() as Promise<{
    streamId: string;
    playbackId: string;
    streamKey: string;
    replaced?: boolean;
    reused?: boolean;
    synced?: boolean;
  }>;
}


/** Poll until Livepeer reports playable sources (HLS warm-up), or give up. */
async function waitForPlaybackSources(
  playbackId: string,
  opts?: { signal?: AbortSignal; maxAttempts?: number; intervalMs?: number },
): Promise<boolean> {
  const maxAttempts = opts?.maxAttempts ?? 15;
  const intervalMs = opts?.intervalMs ?? 2_000;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (opts?.signal?.aborted) return false;
    try {
      const sources = await getDetailPlaybackSource(playbackId, {
        signal: opts?.signal,
      });
      if (sources && sources.length > 0) {
        logger.info("Playback sources ready after WHIP live", {
          playbackId,
          attempt,
          sourceCount: sources.length,
        });
        return true;
      }
    } catch (err) {
      if (opts?.signal?.aborted) return false;
      logger.debug("Playback readiness poll failed:", err);
    }
    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }

  logger.warn("Playback sources not ready before is_live timeout; marking live anyway", {
    playbackId,
    maxAttempts,
  });
  return false;
}

function BroadcastWithControls({
  streamKey,
  streamId: propStreamId,
  playbackId,
  creatorAddress,
  saveRecording = true,
  recordingSettingsReady = true,
  onCredentialsChange,
}: BroadcastProps) {
  const { getAuthHeaders } = useWalletAuth();
  const [activeStreamKey, setActiveStreamKey] = useState(streamKey);
  const [activeStreamId, setActiveStreamId] = useState(propStreamId ?? null);
  const [activePlaybackId, setActivePlaybackId] = useState(playbackId ?? null);

  useEffect(() => {
    setActiveStreamKey(streamKey);
  }, [streamKey]);
  useEffect(() => {
    setActiveStreamId(propStreamId ?? null);
  }, [propStreamId]);
  useEffect(() => {
    setActivePlaybackId(playbackId ?? null);
  }, [playbackId]);

  const resolveIngest = React.useCallback(async (protocol: "WHIP" | "RTMP") => {
    const authHeaders = await getAuthHeaders();
    const response = await fetch("/api/streams/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ creatorAddress, protocol }),
      cache: "no-store",
    });
    if (!response.ok) throw new Error("Could not resolve streaming destination. Try again.");
    return response.json() as Promise<StreamIngestDestination>;
  }, [creatorAddress, getAuthHeaders]);

  const refreshStreamKey = React.useCallback(async () => {
    try {
      const authHeaders = await getAuthHeaders();
      let data = await fetchStreamKeyForCreator(creatorAddress, authHeaders);
      // WHIP already failed with this key — if heal returned the same key, force recreate.
      if (data.streamKey === activeStreamKey && !data.synced && !data.replaced) {
        data = await fetchStreamKeyForCreator(creatorAddress, authHeaders, null, {
          forceReplace: true,
        });
      }
      setActiveStreamKey(data.streamKey);
      setActiveStreamId(data.streamId);
      setActivePlaybackId(data.playbackId);
      onCredentialsChange?.({
        streamKey: data.streamKey,
        streamId: data.streamId,
        playbackId: data.playbackId,
      });
      logger.info("Refreshed Livepeer stream credentials after WHIP 404", {
        streamId: data.streamId,
        playbackId: data.playbackId,
        replaced: data.replaced,
        synced: data.synced,
      });
      return data.streamKey;
    } catch (err) {
      logger.error("Failed to refresh stream key after WHIP 404:", err);
      return null;
    }
  }, [activeStreamKey, creatorAddress, getAuthHeaders, onCredentialsChange]);

  const {
    status,
    startBroadcast,
    stopBroadcast,
    videoRef,
    toggleAudio,
    toggleVideo,
    isAudioEnabled,
    isVideoEnabled,
    devices,
    selectedAudioDeviceId,
    selectedVideoDeviceId,
    changeAudioDevice,
    changeVideoDevice,
    error: broadcastError,
    isScreenSharing,
    toggleScreenShare
  } = useBroadcast({
    resolveIngest: () => resolveIngest("WHIP"),
    streamKey: activeStreamKey,
    refreshStreamKey,
  });

  const finalizeTimeoutsRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const broadcastSessionRef = useRef({ identity: "", reachedLive: false });

  // Sync is_live with DB only after Livepeer playback is ready (or warm-up budget expires).
  // Finalize recordings when broadcast ends.
  useEffect(() => {
    if (!creatorAddress) return;

    const identity = `${creatorAddress}:${activeStreamId}`;
    if (broadcastSessionRef.current.identity !== identity) {
      broadcastSessionRef.current = { identity, reachedLive: false };
    }
    if (status === "live") broadcastSessionRef.current.reachedLive = true;
    // A fresh studio, failed camera setup, or failed connection is not a stop.
    if (status !== "live" && !broadcastSessionRef.current.reachedLive) return;
    if (status !== "live" && status !== "idle" && status !== "error") return;
    const abort = new AbortController();

    const syncStatus = async () => {
      try {
        const auth = walletAuthHeadersToArgs(await getAuthHeaders());
        if (abort.signal.aborted) return;
        if (status === 'live') {
          if (activePlaybackId) {
            await waitForPlaybackSources(activePlaybackId, { signal: abort.signal });
            if (abort.signal.aborted) return;
          }
          if (abort.signal.aborted) return;
          await updateStream(
            creatorAddress,
            { is_live: true, last_live_at: new Date().toISOString() },
            auth,
          );
          logger.info("Stream marked as live in DB (playback-ready gated)", {
            playbackId: activePlaybackId,
          });
        } else if (status === 'idle' || status === 'error') {
          await updateStream(creatorAddress, { is_live: false }, auth);
          if (abort.signal.aborted) return;
          logger.info("Stream marked as offline in DB");
          // Keep the session pending if Stop races a recording update. Its
          // confirmed preference must decide whether to finalize the recording.
          if (!recordingSettingsReady) return;
          broadcastSessionRef.current.reachedLive = false;
          if (status === 'idle' && activeStreamId && saveRecording) {
            // Recording assets may take a minute to process; retry a few times.
            const delays = [15_000, 45_000, 120_000];
            let finalizeAuthBlocked = false;
            finalizeTimeoutsRef.current = delays.map((delay) =>
              setTimeout(() => {
                void (async () => {
                  if (abort.signal.aborted || finalizeAuthBlocked) return;
                  try {
                    const authHeaders = await getAuthHeaders();
                    if (abort.signal.aborted || finalizeAuthBlocked) return;
                    const result = await requestFinalizeStreamRecordings(
                      activeStreamId,
                      authHeaders,
                    );
                    if (abort.signal.aborted) return;
                    if (result.ok) return;
                    logger.error("Stream recording finalize failed", {
                      streamId: activeStreamId,
                      status: result.status,
                      message: result.message,
                    });
                    if (result.status === 401 || result.status === 403) {
                      finalizeAuthBlocked = true;
                      toast.error("Recording finalize was denied. Sign in and try again from your library.");
                    }
                  } catch (err) {
                    if (abort.signal.aborted) return;
                    logger.error("Stream recording finalize request failed", {
                      streamId: activeStreamId,
                      err,
                    });
                  }
                })();
              }, delay),
            );
          }
        }
      } catch (err) {
        if (abort.signal.aborted) return;
        logger.error("Failed to sync stream status:", err);
      }
    };

    void syncStatus();

    return () => {
      abort.abort();
      finalizeTimeoutsRef.current.forEach(clearTimeout);
      finalizeTimeoutsRef.current = [];
    };
  }, [status, creatorAddress, activeStreamId, activePlaybackId, getAuthHeaders, saveRecording, recordingSettingsReady]);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const toggleFullscreen = () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen().then(() => setIsFullscreen(true));
    } else {
      document.exitFullscreen().then(() => setIsFullscreen(false));
    }
  };

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  return (
    <div className="mx-auto w-full">
      <div
        ref={containerRef}
        className="group relative h-full w-full overflow-hidden rounded-sm bg-gray-950 aspect-video flex flex-col"
      >
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className="h-full w-full object-contain bg-black"
        />

        <CreativeBrandOverlay />
        <FloatingTipHearts streamId={activePlaybackId || undefined} />

        {/* Loading / Status Overlay */}
        {(status === 'loading' || status === 'error') && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/50 backdrop-blur-sm z-10">
            {status === 'loading' && <Loader2 className="h-10 w-10 animate-spin text-white mb-2" />}
            {status === 'error' && (
              <div className="text-center px-4">
                <div className="text-red-500 font-bold mb-1">Broadcast Error</div>
                <div className="text-white text-sm">{broadcastError}</div>
              </div>
            )}
          </div>
        )}

        {/* Status Badge */}
        <div className="absolute left-2 top-2 z-20 flex items-center gap-2">
          <div className={cn(
            "flex items-center gap-2 rounded-full px-2 py-1 backdrop-blur-md",
            status === 'live' ? "bg-red-500/90" : "bg-black/50"
          )}>
            <div className={cn(
              "h-2 w-2 rounded-full",
              status === 'live' ? "bg-white animate-pulse" : "bg-gray-400"
            )} />
            <span className="text-xs font-medium text-white uppercase">
              {status === 'live' ? 'Live' : status.toUpperCase()}
            </span>
          </div>
          {isScreenSharing && (
            <div className="flex items-center gap-1 rounded-full px-2 py-1 backdrop-blur-md bg-green-500/80">
              <MonitorUp size={12} className="text-white" />
              <span className="text-xs font-medium text-white">Screen</span>
            </div>
          )}
        </div>

        {/* Controls */}
        <div className={cn(
          "absolute bottom-0 left-0 right-0 p-2 bg-gradient-to-t from-black/80 to-transparent transition-opacity duration-300 z-20",
          status !== 'idle' && "opacity-0 group-hover:opacity-100"
        )}>
          <div className="flex items-center justify-between gap-4">

            {/* Left Controls */}
            <div className="flex items-center gap-2">
              <button
                onClick={toggleVideo}
                className="p-2 rounded-full hover:bg-white/10 text-white transition-colors"
                title={isVideoEnabled ? "Disable Video" : "Enable Video"}
              >
                {isVideoEnabled ? <Video size={20} /> : <VideoOff size={20} className="text-red-500" />}
              </button>
              <button
                onClick={toggleAudio}
                className="p-2 rounded-full hover:bg-white/10 text-white transition-colors"
                title={isAudioEnabled ? "Mute Mic" : "Unmute Mic"}
              >
                {isAudioEnabled ? <Mic size={20} /> : <MicOff size={20} className="text-red-500" />}
              </button>
              <button
                onClick={toggleScreenShare}
                className="p-2 rounded-full hover:bg-white/10 text-white transition-colors"
                title={isScreenSharing ? "Stop Screen Share" : "Share Screen"}
              >
                {isScreenSharing ? <MonitorOff size={20} className="text-green-500" /> : <MonitorUp size={20} />}
              </button>
            </div>

            {/* Right Controls */}
            <div className="flex items-center gap-2">
              <Settings
                streamId={activeStreamId || ""}
                streamKey={activeStreamKey}
                resolveRtmp={() => resolveIngest("RTMP")}
                devices={devices}
                selectedAudioDeviceId={selectedAudioDeviceId}
                selectedVideoDeviceId={selectedVideoDeviceId}
                onAudioDeviceChange={changeAudioDevice}
                onVideoDeviceChange={changeVideoDevice}
              />

              <button
                onClick={toggleFullscreen}
                className="p-2 rounded-full hover:bg-white/10 text-white transition-colors"
              >
                {isFullscreen ? <Minimize size={20} /> : <Maximize size={20} />}
              </button>

              {status === 'live' ? (
                <button
                  onClick={stopBroadcast}
                  className="flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white px-4 py-2 rounded-md font-medium text-sm transition-colors"
                >
                  <Square size={16} fill="currentColor" />
                  Stop
                </button>
              ) : (
                <button
                  onClick={startBroadcast}
                  disabled={status === 'loading' || !recordingSettingsReady}
                  className="flex items-center gap-2 bg-white hover:bg-gray-100 text-black px-4 py-2 rounded-md font-medium text-sm transition-colors disabled:opacity-50"
                >
                  <Radio size={16} className={status === 'loading' ? 'animate-spin' : ''} />
                  Go Live
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export const BroadcastLoading = ({
  title,
  description,
}: {
  title?: React.ReactNode;
  description?: React.ReactNode;
}) => (
  <div className="relative flex aspect-video w-full flex-col-reverse gap-2 overflow-hidden rounded-sm bg-white/10 px-2 py-2">
    <div className="flex justify-between">
      <div className="flex items-center gap-1.5">
        <div className="h-5 w-5 animate-pulse overflow-hidden rounded-lg bg-white/5" />
        <div className="h-5 w-14 animate-pulse overflow-hidden rounded-lg bg-white/5" />
      </div>
      <div className="flex items-center gap-1.5">
        <div className="h-5 w-5 animate-pulse overflow-hidden rounded-lg bg-white/5" />
        <div className="h-5 w-5 animate-pulse overflow-hidden rounded-lg bg-white/5" />
      </div>
    </div>
    <div className="h-1.5 w-full animate-pulse overflow-hidden rounded-lg bg-white/5" />
    {title && (
      <div className="absolute inset-8 flex flex-col items-center justify-center gap-1 text-center">
        <span className="text-base font-medium text-white">{title}</span>
        {description && (
          <span className="text-xs text-white">{description}</span>
        )}
      </div>
    )}
  </div>
);

interface SettingsProps {
  streamId: string;
  streamKey?: string | null;
  resolveRtmp: () => Promise<StreamIngestDestination>;
  devices: MediaDeviceInfo[];
  selectedAudioDeviceId: string;
  selectedVideoDeviceId: string;
  onAudioDeviceChange: (id: string) => void;
  onVideoDeviceChange: (id: string) => void;
}

const Settings = ({
  streamId,
  streamKey,
  resolveRtmp,
  devices,
  selectedAudioDeviceId,
  selectedVideoDeviceId,
  onAudioDeviceChange,
  onVideoDeviceChange
}: SettingsProps) => {

  const copyToClipboard = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copied to clipboard!`);
    } catch (err) {
      logger.error("Failed to copy:", err);
      toast.error("Failed to copy to clipboard");
    }
  };

  const [rtmpUrl, setRtmpUrl] = useState<string | null>(null);
  const [rtmpError, setRtmpError] = useState<string | null>(null);
  const [isLoadingRtmp, setIsLoadingRtmp] = useState(false);
  const rtmpRequestRef = useRef(0);
  useEffect(() => {
    rtmpRequestRef.current += 1;
    setRtmpUrl(null);
    setRtmpError(null);
    setIsLoadingRtmp(false);
    return () => { rtmpRequestRef.current += 1; };
  }, [streamId, streamKey]);
  async function loadRtmp() {
    const requestId = ++rtmpRequestRef.current;
    setIsLoadingRtmp(true);
    setRtmpUrl(null);
    setRtmpError(null);
    try {
      const destination = await resolveRtmp();
      if (!destination.rtmpUrl) throw new Error("RTMP is unavailable");
      if (requestId === rtmpRequestRef.current) setRtmpUrl(destination.rtmpUrl);
    } catch {
      if (requestId === rtmpRequestRef.current) setRtmpError("Could not load streaming settings. Try again.");
    } finally {
      if (requestId === rtmpRequestRef.current) setIsLoadingRtmp(false);
    }
  }

  const rtmpSettings = React.useMemo(() => {
    if (!rtmpUrl) return null;
    try {
      const url = new URL(rtmpUrl);
      const separator = url.pathname.lastIndexOf("/");
      const key = url.pathname.slice(separator + 1);
      if (!key) return null;
      return {
        server: `${url.protocol}//${url.host}${url.pathname.slice(0, separator + 1)}`,
        key: `${decodeURIComponent(key)}${url.search}`,
      };
    } catch { return null; }
  }, [rtmpUrl]);

  // Filter devices
  const audioDevices = devices.filter(d => d.kind === 'audioinput');
  const videoDevices = devices.filter(d => d.kind === 'videoinput');

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="p-2 rounded-full hover:bg-white/10 text-white transition-colors"
          aria-label="Stream settings"
        >
          <SettingsIcon size={20} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="w-80 rounded-md border border-white/20 bg-gray-900/95 p-4 shadow-xl backdrop-blur-md text-white z-50"
          side="top"
          align="end"
          sideOffset={5}
        >
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h4 className="font-medium">Settings</h4>
              <Popover.Close className="rounded-full p-1 hover:bg-white/10">
                <XIcon size={16} />
              </Popover.Close>
            </div>

            {/* Device Selection */}
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs text-gray-400">Camera</label>
                <Select value={selectedVideoDeviceId} onValueChange={onVideoDeviceChange}>
                  <SelectTrigger className="w-full bg-black/40 border-white/10 h-8 text-xs">
                    <SelectValue placeholder="Select Camera" />
                  </SelectTrigger>
                  <SelectContent className="bg-gray-900 border-white/10 text-white">
                    {videoDevices.map(device => (
                      <SelectItem key={device.deviceId} value={device.deviceId} className="text-xs hover:bg-white/10 focus:bg-white/10">
                        {device.label || `Camera ${device.deviceId.slice(0, 5)}...`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <label className="text-xs text-gray-400">Microphone</label>
                <Select value={selectedAudioDeviceId} onValueChange={onAudioDeviceChange}>
                  <SelectTrigger className="w-full bg-black/40 border-white/10 h-8 text-xs">
                    <SelectValue placeholder="Select Microphone" />
                  </SelectTrigger>
                  <SelectContent className="bg-gray-900 border-white/10 text-white">
                    {audioDevices.map(device => (
                      <SelectItem key={device.deviceId} value={device.deviceId} className="text-xs hover:bg-white/10 focus:bg-white/10">
                        {device.label || `Mic ${device.deviceId.slice(0, 5)}...`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Stream Info Section */}
            <div className="border-t border-white/10 pt-3">
              <h4 className="text-xs font-semibold text-gray-400 uppercase mb-2">OBS / RTMP Info</h4>
              <button onClick={loadRtmp} disabled={isLoadingRtmp} className="text-sm text-white disabled:opacity-50">
                {isLoadingRtmp ? "Loading…" : "Load streaming settings"}
              </button>
              {rtmpError && <p role="alert" className="text-sm text-red-400">{rtmpError}</p>}
              {rtmpSettings && (
                <div className="mt-2 space-y-2">
                  <label className="block text-xs" htmlFor="broadcast-rtmp-server">Server URL</label>
                  <div className="flex gap-1">
                    <input id="broadcast-rtmp-server" readOnly value={rtmpSettings.server} className="min-w-0 flex-1 bg-black/40 border border-white/10 rounded px-2 py-1 text-xs" />
                    <button onClick={() => copyToClipboard(rtmpSettings.server, "Server URL")} aria-label="Copy RTMP server URL" className="p-1 hover:bg-white/10 rounded"><CopyIcon size={12} /></button>
                  </div>
                  <label className="block text-xs" htmlFor="broadcast-rtmp-key">Stream Key</label>
                  <div className="flex gap-1">
                    <input id="broadcast-rtmp-key" readOnly value={rtmpSettings.key} type="password" className="min-w-0 flex-1 bg-black/40 border border-white/10 rounded px-2 py-1 text-xs" />
                    <button onClick={() => copyToClipboard(rtmpSettings.key, "Stream Key")} aria-label="Copy RTMP stream key" className="p-1 hover:bg-white/10 rounded"><CopyIcon size={12} /></button>
                  </div>
                </div>
              )}
            </div>
          </div>
          <Popover.Arrow className="fill-gray-900 stroke-white/20" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};

export { BroadcastWithControls as Broadcast };
export default BroadcastWithControls;
