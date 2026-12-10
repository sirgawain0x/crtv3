/**
 * Runtime compatibility for the FrameWorks player on modern Android.
 *
 * player-core@0.7.2 rejects hls.js for ALL Android-mobile browsers (blanket
 * gate in HlsJsPlayer), while this app does not install video.js, so on
 * Android selection falls through to a guaranteed
 * "Cannot find module 'video.js'" crash on every video. An install-time
 * patch-package fix was tried first, but production-bundle forensics proved
 * the patched file never reaches the served chunks (the postinstall patch
 * step silently does nothing in the deploy environment), so this module
 * applies the equivalent fix at runtime, in app code that ships
 * deterministically with the page bundle.
 *
 * Behavior: on Android 8+ with working MSE/AVC, an hls.js combination that
 * the blanket gate rejects is re-evaluated through the gate-free VideoJS
 * compatibility probe (same protocol + codec checks, which VideoJS runs
 * without any Android gate). Delegated calls strip auth headers and default
 * missing track metadata, matching hls.js semantics (the VideoJS probe
 * would otherwise false-reject both). Everything else — older Android, desktop,
 * iOS, missing MSE, and codecs the delegate also rejects — behaves exactly
 * as the SDK decides. Install is idempotent and safe to call repeatedly.
 */

export const ANDROID_HLSJS_MIN_MAJOR = 8;

const BASELINE_AVC_MSE_MIME = 'video/mp4;codecs="avc1.42E01E"';

const MANAGER_PATCHED = Symbol.for("crtv3.androidPlayerCompat.managerPatched");
const PLAYER_WRAPPED = Symbol.for("crtv3.androidPlayerCompat.playerWrapped");

export function androidMajorFromUserAgent(userAgent: string): number {
  if (!userAgent) return 0;
  const match = /android\s(\d+)/i.exec(userAgent);
  if (!match) return 0;
  const major = parseInt(match[1], 10);
  return Number.isFinite(major) ? major : 0;
}

export function isModernAndroid(userAgent: string): boolean {
  return androidMajorFromUserAgent(userAgent) >= ANDROID_HLSJS_MIN_MAJOR;
}

/**
 * Fail-closed MSE sanity probe: baseline H.264 must be appendable before
 * this module overrides anything the SDK decided.
 */
export function hasBaselineMseAvcSupport(): boolean {
  try {
    if (typeof MediaSource === "undefined") return false;
    const probe = MediaSource.isTypeSupported;
    if (typeof probe !== "function") return false;
    return probe.call(MediaSource, BASELINE_AVC_MSE_MIME);
  } catch {
    return false;
  }
}

export type CompatPlayerInstance = {
  capability?: { shortname?: string; name?: string };
  isBrowserSupported?: (mimeType: string, source: unknown, streamInfo: unknown) => unknown;
};

export type CompatPlayerRegistry = {
  values: () => Iterable<CompatPlayerInstance>;
};

export type CompatPlayerManager = {
  players?: CompatPlayerRegistry;
};

function asRecord(value: unknown): Record<string | symbol, unknown> | null {
  if (typeof value !== "object" || value === null) return null;
  return value as Record<string | symbol, unknown>;
}

/**
 * The VideoJS probe unconditionally rejects sources with headers, while
 * hls.js attaches them fine over MSE. Headers are irrelevant to the
 * compatibility question being delegated, so strip them (on a copy).
 */
function stripSourceHeaders(source: unknown): unknown {
  if (!source || typeof source !== "object") return source;
  const copy = { ...(source as Record<string, unknown>) };
  delete copy.headers;
  return copy;
}

/**
 * The VideoJS probe loops track metadata unguarded while hls.js assumes
 * compatibility until metadata arrives. Mirror the hls.js behavior so
 * missing metadata cannot falsely reject (on a copy; never mutates).
 */
function normalizeStreamInfoTracks(streamInfo: unknown): unknown {
  if (!streamInfo || typeof streamInfo !== "object") return streamInfo;
  const info = streamInfo as { meta?: unknown };
  const meta = (info.meta && typeof info.meta === "object" ? info.meta : {}) as {
    tracks?: unknown;
  };
  if (Array.isArray(meta.tracks)) return streamInfo;
  return { ...(streamInfo as Record<string, unknown>), meta: { ...meta, tracks: [] } };
}

/**
 * Wrap one hls.js player instance so the blanket Android rejection is
 * re-evaluated through the gate-free VideoJS probe. Returns true when the
 * instance is (now) wrapped.
 */
export function wrapHlsJsInstanceForAndroid(
  hlsjs: CompatPlayerInstance | null | undefined,
  videojs: CompatPlayerInstance | null | undefined,
): boolean {
  const record = asRecord(hlsjs);
  const original = hlsjs?.isBrowserSupported;
  if (!record || !hlsjs || typeof original !== "function") return false;
  if (record[PLAYER_WRAPPED]) return true;
  const delegate =
    videojs && typeof videojs.isBrowserSupported === "function"
      ? videojs.isBrowserSupported.bind(videojs)
      : null;
  const boundOriginal = original.bind(hlsjs);
  hlsjs.isBrowserSupported = (mimeType, source, streamInfo) => {
    let verdict: unknown = false;
    try {
      verdict = boundOriginal(mimeType, source, streamInfo);
    } catch {
      verdict = false;
    }
    if (verdict) return verdict;
    if (!hasBaselineMseAvcSupport()) return false;
    if (!delegate) return false;
    try {
      return delegate(
        mimeType,
        stripSourceHeaders(source),
        normalizeStreamInfoTracks(streamInfo),
      );
    } catch {
      return false;
    }
  };
  record[PLAYER_WRAPPED] = true;
  return true;
}

/**
 * Wrap the hls.js instance registered on a manager (if present). Safe to
 * call on every selection; the instance wrap itself is idempotent.
 */
export function wrapManagerHlsJsInstances(manager: unknown): boolean {
  const players = (manager as CompatPlayerManager | null)?.players;
  if (!players || typeof players.values !== "function") return false;
  const list = Array.from(players.values());
  const hlsjs = list.find((player) => player?.capability?.shortname === "hlsjs");
  const videojs = list.find((player) => player?.capability?.shortname === "videojs");
  if (!hlsjs) return false;
  return wrapHlsJsInstanceForAndroid(hlsjs, videojs);
}

/**
 * Install the compat onto PlayerManager (pass the class, re-exported from
 * "@livepeer-frameworks/player-react"). Wraps computeAllCombinations so
 * every selection first wraps the hls.js instance; the original scoring
 * path then computes correct scores and track types. No-op off modern
 * Android, without baseline MSE/AVC, or when already installed.
 */
export function installAndroidHlsJsCompat(managerClass: unknown): boolean {
  if (typeof window === "undefined") return false;
  let userAgent = "";
  try {
    userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent;
  } catch {
    return false;
  }
  if (!isModernAndroid(userAgent)) return false;
  if (!hasBaselineMseAvcSupport()) return false;
  const prototype = (managerClass as { prototype?: unknown } | null)?.prototype;
  const record = asRecord(prototype);
  const original = record?.computeAllCombinations;
  if (!record || typeof original !== "function") return false;
  if (record[MANAGER_PATCHED]) return true;
  const originalFn = original as (this: unknown, ...args: unknown[]) => unknown;
  record.computeAllCombinations = function (this: unknown, ...args: unknown[]) {
    try {
      wrapManagerHlsJsInstances(this);
    } catch {
      /* never break selection */
    }
    return originalFn.apply(this, args);
  };
  record[MANAGER_PATCHED] = true;
  return true;
}
