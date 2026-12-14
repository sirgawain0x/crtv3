"use client";

import React from "react";
import * as LivepeerPlayer from "@livepeer/react/player";
import { UnmuteIcon } from "@livepeer/react/assets";
import { cn } from "@/lib/utils";

/**
 * Shared "Tap to unmute" pill for every Livepeer-based player.
 *
 * All app players start silent so mobile autoplay is allowed; this pill is
 * the visible way back to sound. It only renders while the player is muted.
 */
export function UnmutePill({ className }: { className?: string }) {
  return (
    <LivepeerPlayer.VolumeIndicator matcher={false}>
      <LivepeerPlayer.MuteTrigger
        className={cn(
          "absolute right-3 top-3 z-30 flex touch-none items-center gap-1.5 rounded-full bg-black/60 px-3 py-1.5 text-xs font-medium text-white backdrop-blur-sm transition-colors hover:bg-black/80",
          className,
        )}
        aria-label="Tap to unmute"
      >
        <UnmuteIcon className="h-4 w-4 text-white" />
        Tap to unmute
      </LivepeerPlayer.MuteTrigger>
    </LivepeerPlayer.VolumeIndicator>
  );
}
