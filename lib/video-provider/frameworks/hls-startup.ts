/**
 * Weak-signal startup settings for the FrameWorks HLS player.
 *
 * player-core@0.7.2 runs a startup watchdog that only reads the legacy
 * `manifestLoadingTimeOut` key and otherwise falls back to 10 seconds, while
 * its ABR assumes a 5 Mbps connection out of the box. On slow mobile links
 * that combination fails before the first frame. These overrides widen the
 * watchdog, start the bandwidth estimate from the real connection (or a
 * modest guess where the phone reports nothing), and keep renditions at or
 * below the on-screen player size.
 */

/** Startup watchdog budget: patience for slow links instead of the 10s default. */
export const HLS_STARTUP_TIMEOUT_MS = 45_000;

/** Start estimate where the Network Information API is missing (all iPhones). */
export const FALLBACK_BANDWIDTH_BPS = 1_000_000;

/** Never start above this even when the phone claims a fast link. */
export const MAX_START_BANDWIDTH_BPS = 2_000_000;

export type WeakSignalHlsConfig = {
  manifestLoadingTimeOut: number;
  abrEwmaDefaultEstimate: number;
  capLevelToPlayerSize: boolean;
  /** First rung only — the ABR keeps adjusting up and down after startup. */
  startLevel: number;
};

/** Lowest rung of the FrameWorks ladder (360p, 900 kbps). */
export const START_AT_LOWEST_RUNG = 0;

export function estimateInitialBandwidthBps(
  downlinkMbps?: number | null,
): number {
  if (
    typeof downlinkMbps === "number" &&
    Number.isFinite(downlinkMbps) &&
    downlinkMbps > 0
  ) {
    return Math.min(
      Math.round(downlinkMbps * 1_000_000),
      MAX_START_BANDWIDTH_BPS,
    );
  }
  return FALLBACK_BANDWIDTH_BPS;
}

export function buildWeakSignalHlsConfig(
  downlinkMbps?: number | null,
): WeakSignalHlsConfig {
  return {
    manifestLoadingTimeOut: HLS_STARTUP_TIMEOUT_MS,
    abrEwmaDefaultEstimate: estimateInitialBandwidthBps(downlinkMbps),
    capLevelToPlayerSize: true,
    startLevel: START_AT_LOWEST_RUNG,
  };
}

export const WEAK_SIGNAL_MESSAGE =
  "Your connection is too slow to start this video right now. Move to a stronger signal or Wi-Fi and tap Retry.";

const WEAK_SIGNAL_PATTERNS =
  /startup|timed?\s?out|timeout|network|hls|manifest|fragment|could not be (loaded|opened)/i;

/** True when the player error looks like a slow link rather than a dead stream. */
export function isWeakSignalError(message: string | null | undefined): boolean {
  if (!message) return false;
  return WEAK_SIGNAL_PATTERNS.test(message);
}
