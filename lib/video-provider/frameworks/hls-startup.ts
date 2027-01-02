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

export function buildFrameworksHlsConfig(
  downlinkMbps?: number | null,
  opts?: { isVod?: boolean },
) {
  return {
    ...buildWeakSignalHlsConfig(downlinkMbps),
    startFragPrefetch: true,
    backBufferLength: 30,
    ...(opts?.isVod ? { lowLatencyMode: false } : {}),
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
  };
}

const HLS_CONFIG_PATCHED = Symbol.for("crtv3.frameworksHlsConfig.patched");

/** Read `navigator.connection.downlink` safely (returns undefined during SSR or on Safari/iOS). */
export function readDownlinkMbps(): number | undefined {
  if (typeof navigator === "undefined") return undefined;
  try {
    return (navigator as Navigator & { connection?: { downlink?: number } })
      .connection?.downlink;
  } catch {
    return undefined;
  }
}

/**
 * Inject weak-signal `hlsConfig` into `PlayerManager.prototype.initializePlayer`.
 *
 * `player-react` and `PlayerController` strip `options.hlsConfig` before calling
 * `PlayerManager`, so wrapping `initializePlayer` at the manager level is the
 * deterministic point where `HlsJsPlayer` receives our 45s watchdog timeout,
 * low starting rendition, and exponential retry policies.
 */
export function installFrameworksHlsConfig(managerClass: unknown): boolean {
  if (typeof window === "undefined") return false;
  const prototype = (managerClass as { prototype?: unknown } | null)?.prototype;
  if (typeof prototype !== "object" || prototype === null) return false;
  const record = prototype as Record<string | symbol, unknown>;
  const original = record.initializePlayer;
  if (typeof original !== "function") return false;
  if (record[HLS_CONFIG_PATCHED]) return true;

  const originalFn = original as (this: unknown, ...args: unknown[]) => unknown;
  record.initializePlayer = function (this: unknown, ...args: unknown[]) {
    let nextArgs = args;
    try {
      const streamInfo = args[1];
      const isVod = Boolean(
        streamInfo &&
          typeof streamInfo === "object" &&
          (streamInfo as { type?: unknown }).type === "vod",
      );
      const candidate = args[2];
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        const playerOptions = candidate as Record<string, unknown>;
        const existingHlsConfig =
          playerOptions.hlsConfig &&
          typeof playerOptions.hlsConfig === "object" &&
          !Array.isArray(playerOptions.hlsConfig)
            ? (playerOptions.hlsConfig as Record<string, unknown>)
            : {};
        nextArgs = [...args];
        nextArgs[2] = {
          ...playerOptions,
          hlsConfig: {
            ...buildFrameworksHlsConfig(readDownlinkMbps(), { isVod }),
            ...existingHlsConfig,
          },
        };
      }
    } catch {
      nextArgs = args;
    }
    return originalFn.apply(this, nextArgs);
  };
  record[HLS_CONFIG_PATCHED] = true;
  return true;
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

const NON_RETRYABLE_ERROR_PATTERNS =
  /isn['’]t public|not public|stream_not_public|tenant_unverified|not found|unauthorized|forbidden|access denied/i;

/** True when the player/gateway error is deterministic and auto-retrying will not help. */
export function isNonRetryableFrameworksError(
  message: string | null | undefined,
): boolean {
  if (!message) return false;
  return NON_RETRYABLE_ERROR_PATTERNS.test(message);
}
