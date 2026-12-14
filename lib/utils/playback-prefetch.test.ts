import { describe, expect, it } from "vitest";
import {
  PLAYBACK_SOURCE_FRESH_MS,
  PLAYBACK_SOURCE_TTL_MS,
  isPlaybackSourceFresh,
} from "./playback-prefetch";

const NOW = new Date("2026-12-13T12:00:00Z").getTime();

describe("playback prefetch freshness", () => {
  it("keeps the freshness window inside the token lifetime", () => {
    // Homepage playback URLs carry a viewer JWT valid for 60 minutes;
    // the reuse window must stay comfortably inside that.
    expect(PLAYBACK_SOURCE_TTL_MS).toBe(3_600_000);
    expect(PLAYBACK_SOURCE_FRESH_MS).toBeLessThan(PLAYBACK_SOURCE_TTL_MS);
  });

  it("reuses a source fetched moments ago", () => {
    expect(isPlaybackSourceFresh(NOW - 60_000, NOW)).toBe(true);
  });

  it("refetches a source older than the freshness window", () => {
    expect(isPlaybackSourceFresh(NOW - PLAYBACK_SOURCE_FRESH_MS - 1, NOW)).toBe(
      false,
    );
  });

  it("fetches when nothing was prefetched yet", () => {
    expect(isPlaybackSourceFresh(undefined, NOW)).toBe(false);
  });
});
