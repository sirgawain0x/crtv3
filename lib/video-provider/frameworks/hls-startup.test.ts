import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FALLBACK_BANDWIDTH_BPS,
  HLS_STARTUP_TIMEOUT_MS,
  MAX_START_BANDWIDTH_BPS,
  WEAK_SIGNAL_MESSAGE,
  buildFrameworksHlsConfig,
  buildWeakSignalHlsConfig,
  estimateInitialBandwidthBps,
  installFrameworksHlsConfig,
  isNonRetryableFrameworksError,
  isWeakSignalError,
} from "./hls-startup";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("weak-signal HLS startup", () => {
  it("gives startup 45 seconds instead of the SDK 10 second default", () => {
    expect(HLS_STARTUP_TIMEOUT_MS).toBe(45_000);
  });

  it("derives the start bandwidth from the reported connection", () => {
    expect(estimateInitialBandwidthBps(1.5)).toBe(1_500_000);
    expect(estimateInitialBandwidthBps(2.5)).toBe(MAX_START_BANDWIDTH_BPS);
  });

  it("falls back to a modest 1 Mbps guess where the phone reports nothing", () => {
    expect(estimateInitialBandwidthBps(undefined)).toBe(FALLBACK_BANDWIDTH_BPS);
    expect(estimateInitialBandwidthBps(null)).toBe(FALLBACK_BANDWIDTH_BPS);
    expect(estimateInitialBandwidthBps(Number.NaN)).toBe(FALLBACK_BANDWIDTH_BPS);
    expect(estimateInitialBandwidthBps(0)).toBe(FALLBACK_BANDWIDTH_BPS);
    expect(estimateInitialBandwidthBps(-3)).toBe(FALLBACK_BANDWIDTH_BPS);
  });

  it("builds overrides the old watchdog and the ABR both read", () => {
    const config = buildWeakSignalHlsConfig(0.4);
    expect(config).toMatchObject({
      manifestLoadingTimeOut: HLS_STARTUP_TIMEOUT_MS,
      abrEwmaDefaultEstimate: 400_000,
      capLevelToPlayerSize: true,
      startLevel: 0,
    });
  });

  it("caps an optimistic connection report so startup stays small", () => {
    const config = buildWeakSignalHlsConfig(25);
    expect(config.abrEwmaDefaultEstimate).toBeLessThanOrEqual(2_000_000);
  });

  it("recognizes transport and startup failures as weak-signal errors", () => {
    expect(
      isWeakSignalError("HLS fatal startup timed out before media became playable"),
    ).toBe(true);
    expect(isWeakSignalError("HLS fatal error: networkError:manifestLoadError")).toBe(
      true,
    );
    expect(isWeakSignalError("The stream could not be loaded. Please try again.")).toBe(
      true,
    );
    expect(isWeakSignalError("Gateway unavailable")).toBe(false);
    expect(isWeakSignalError(null)).toBe(false);
    expect(isWeakSignalError(undefined)).toBe(false);
  });

  it("uses plain words with a next step, not technical jargon", () => {
    expect(WEAK_SIGNAL_MESSAGE).toContain("too slow");
    expect(WEAK_SIGNAL_MESSAGE).toContain("Retry");
    expect(WEAK_SIGNAL_MESSAGE).not.toMatch(/HLS|manifest|fragment|ABR/i);
  });

  it("enables startFragPrefetch, backBufferLength, and disables lowLatencyMode for VOD", () => {
    const vodConfig = buildFrameworksHlsConfig(null, { isVod: true });
    expect(vodConfig.startFragPrefetch).toBe(true);
    expect(vodConfig.backBufferLength).toBe(30);
    expect(vodConfig.lowLatencyMode).toBe(false);

    const liveConfig = buildFrameworksHlsConfig(null, { isVod: false });
    expect(liveConfig.startFragPrefetch).toBe(true);
    expect(liveConfig.backBufferLength).toBe(30);
    expect("lowLatencyMode" in liveConfig).toBe(false);
  });

  it("injects weak-signal hlsConfig through PlayerManager.prototype.initializePlayer", () => {
    vi.stubGlobal("window", {});
    const original = vi.fn();
    class FakeManager {}
    (FakeManager.prototype as Record<string, unknown>).initializePlayer = original;

    expect(installFrameworksHlsConfig(FakeManager)).toBe(true);
    // Idempotent: a second install does not wrap twice.
    expect(installFrameworksHlsConfig(FakeManager)).toBe(true);

    const mgr = new FakeManager() as {
      initializePlayer: (
        c: unknown,
        s: unknown,
        opts: Record<string, unknown>,
        m: unknown,
      ) => void;
    };
    mgr.initializePlayer("container", { type: "vod" }, { autoplay: true }, "managerOpts");

    expect(original).toHaveBeenCalledTimes(1);
    const passedOpts = original.mock.calls[0][2] as {
      autoplay: boolean;
      hlsConfig: Record<string, unknown>;
    };
    expect(passedOpts.autoplay).toBe(true);
    expect(passedOpts.hlsConfig.manifestLoadingTimeOut).toBe(45_000);
    expect(passedOpts.hlsConfig.startLevel).toBe(0);
    expect(passedOpts.hlsConfig.startFragPrefetch).toBe(true);
    expect(passedOpts.hlsConfig.backBufferLength).toBe(30);
    expect(passedOpts.hlsConfig.lowLatencyMode).toBe(false);
    expect(passedOpts.hlsConfig.manifestLoadPolicy).toBeDefined();
    expect(buildFrameworksHlsConfig().fragLoadPolicy).toBeDefined();

    // Live streams omit lowLatencyMode override so live-edge behavior stays intact.
    mgr.initializePlayer("container", { type: "live" }, { autoplay: true }, "managerOpts");
    const liveOpts = original.mock.calls[1][2] as {
      hlsConfig: Record<string, unknown>;
    };
    expect("lowLatencyMode" in liveOpts.hlsConfig).toBe(false);

    // Caller-supplied hlsConfig keys win over injected defaults.
    mgr.initializePlayer(
      "container",
      "streamInfo",
      { autoplay: false, hlsConfig: { startLevel: 2 } },
      "managerOpts",
    );
    const overriddenOpts = original.mock.calls[2][2] as {
      autoplay: boolean;
      hlsConfig: Record<string, unknown>;
    };
    expect(overriddenOpts.autoplay).toBe(false);
    expect(overriddenOpts.hlsConfig.startLevel).toBe(2);
    expect(overriddenOpts.hlsConfig.manifestLoadingTimeOut).toBe(45_000);
  });

  it("is a no-op during SSR when window is undefined", () => {
    vi.stubGlobal("window", undefined);
    class FakeManager {}
    (FakeManager.prototype as Record<string, unknown>).initializePlayer = vi.fn();
    expect(installFrameworksHlsConfig(FakeManager)).toBe(false);
  });

  it("identifies deterministic gateway/access errors as non-retryable", () => {
    expect(isNonRetryableFrameworksError("This stream isn't public yet")).toBe(true);
    expect(isNonRetryableFrameworksError("This stream isn’t public yet")).toBe(true);
    expect(isNonRetryableFrameworksError("STREAM_NOT_PUBLIC")).toBe(true);
    expect(isNonRetryableFrameworksError("tenant_unverified")).toBe(true);
    expect(isNonRetryableFrameworksError("Stream not found")).toBe(true);
    expect(isNonRetryableFrameworksError("Unauthorized")).toBe(true);
    expect(isNonRetryableFrameworksError("Forbidden")).toBe(true);
    expect(isNonRetryableFrameworksError("Access denied")).toBe(true);

    expect(isNonRetryableFrameworksError(null)).toBe(false);
    expect(isNonRetryableFrameworksError(undefined)).toBe(false);
    expect(isNonRetryableFrameworksError("")).toBe(false);
    expect(isNonRetryableFrameworksError("Gateway unavailable")).toBe(false);
    expect(
      isNonRetryableFrameworksError(
        "HLS fatal startup timed out before media became playable",
      ),
    ).toBe(false);
    expect(isNonRetryableFrameworksError("network error")).toBe(false);
  });
});
