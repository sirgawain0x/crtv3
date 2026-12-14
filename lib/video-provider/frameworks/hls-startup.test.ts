import { describe, expect, it } from "vitest";
import {
  FALLBACK_BANDWIDTH_BPS,
  HLS_STARTUP_TIMEOUT_MS,
  MAX_START_BANDWIDTH_BPS,
  WEAK_SIGNAL_MESSAGE,
  buildWeakSignalHlsConfig,
  estimateInitialBandwidthBps,
  isWeakSignalError,
} from "./hls-startup";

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
});
