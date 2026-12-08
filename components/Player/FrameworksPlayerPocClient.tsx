"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type { PlayerState } from "@livepeer-frameworks/player-react";
import {
  CreativeFrameworksPlayer,
  type FrameworksContentType,
} from "@/components/Player/CreativeFrameworksPlayer";
import { CreativeBrandOverlay } from "@/components/Player/CreativeBrandOverlay";
import { Button } from "@/components/ui/button";
import { useWalletAuth } from "@/lib/auth/useWalletAuth";
import { useUser } from "@/lib/wallet/react";
import { PlaybackAuthorizationError } from "@/lib/hooks/livepeer/useDetailPlaybackSources";
import {
  fetchFrameworksPlaybackSession,
  type FrameworksPlaybackSession,
} from "@/lib/video-provider/frameworks/playback-session";

type FrameworksPlayerPocClientProps = {
  playbackId: string;
  contentType?: FrameworksContentType;
};

export function FrameworksPlayerPocClient({
  playbackId,
  contentType = "vod",
}: FrameworksPlayerPocClientProps) {
  const user = useUser();
  const { getAuthHeaders, getCachedAuthHeaders, isReady: walletAuthReady } = useWalletAuth();
  const [session, setSession] = useState<FrameworksPlaybackSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [playerState, setPlayerState] = useState<PlayerState>("booting");
  const requestRef = useRef<AbortController | null>(null);

  const loadSession = useCallback(
    async (verifyWallet = false) => {
      requestRef.current?.abort();
      const controller = new AbortController();
      requestRef.current = controller;

      setLoading(true);
      setError(null);
      setAuthRequired(false);

      try {
        const authHeaders = verifyWallet ? await getAuthHeaders() : getCachedAuthHeaders();
        if (controller.signal.aborted) return;

        const nextSession = await fetchFrameworksPlaybackSession(playbackId, {
          signal: controller.signal,
          authHeaders: authHeaders ?? undefined,
          companionAddress: user?.address,
        });
        if (controller.signal.aborted) return;

        setSession(nextSession);
      } catch (err) {
        if (controller.signal.aborted) return;
        if (err instanceof DOMException && err.name === "AbortError") return;

        if (err instanceof PlaybackAuthorizationError) {
          setAuthRequired(true);
          setError(
            err.status === 401
              ? "Wallet verification is required to watch this video."
              : "You do not have permission to view this video. Verify your wallet access to continue.",
          );
        } else {
          setError("Unable to initialize FrameWorks playback session.");
        }
        setSession(null);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [playbackId, getAuthHeaders, getCachedAuthHeaders, user?.address],
  );

  useEffect(() => {
    void loadSession();
    return () => requestRef.current?.abort();
  }, [loadSession]);

  return (
    <div className="mx-auto max-w-4xl space-y-4 px-4 py-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">FrameWorks Native Player POC</h1>
          <p className="text-sm text-muted-foreground">
            Playback ID: <code>{playbackId}</code> · Canonical Content ID:{" "}
            <code>{session?.contentId ?? playbackId}</code>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span
            data-testid="fw-player-state"
            className="rounded border px-2 py-1 text-xs font-mono"
          >
            {loading ? "authorizing" : playerState}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => void loadSession()}>
            Retry fresh session
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="flex aspect-video w-full items-center justify-center rounded-lg bg-gray-900 text-sm text-white">
          Authorizing playback session...
        </div>
      ) : error || !session ? (
        <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-lg bg-gray-900 p-6 text-center text-white">
          <p className="text-base font-medium">
            {authRequired ? "Access verification required" : "Playback unavailable"}
          </p>
          <p className="text-sm text-gray-300">{error ?? "Unable to load video."}</p>
          <div className="flex gap-2">
            {authRequired && walletAuthReady ? (
              <Button type="button" onClick={() => void loadSession(true)}>
                Verify wallet access
              </Button>
            ) : null}
            <Button type="button" variant="outline" onClick={() => void loadSession()}>
              Retry
            </Button>
          </div>
        </div>
      ) : (
        <CreativeFrameworksPlayer
          contentId={session.contentId}
          contentType={contentType}
          viewerJwt={session.viewerJwt}
          onStateChange={setPlayerState}
          onRetry={() => void loadSession()}
          overlayChildren={<CreativeBrandOverlay />}
        />
      )}
    </div>
  );
}
