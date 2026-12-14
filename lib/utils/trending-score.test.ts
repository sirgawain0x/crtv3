import { describe, expect, it } from "vitest";
import {
  rankTrendingVideos,
  trendingScore,
} from "./trending-score";

const DAY_MS = 86_400_000;
const NOW = new Date("2026-12-13T12:00:00Z").getTime();

function daysAgo(days: number): Date {
  return new Date(NOW - days * DAY_MS);
}

describe("trendingScore", () => {
  it("scores views against age so a fresh hit outranks an old viral video", () => {
    const freshHit = trendingScore(500, daysAgo(1), NOW);
    const oldViral = trendingScore(10_000, daysAgo(100), NOW);
    expect(freshHit).toBeGreaterThan(oldViral);
  });

  it("lets an old video with many views outrank a new video with almost none", () => {
    const oldViral = trendingScore(10_000, daysAgo(100), NOW);
    const newQuiet = trendingScore(5, daysAgo(1), NOW);
    expect(oldViral).toBeGreaterThan(newQuiet);
  });

  it("scores zero views as zero and never returns NaN", () => {
    expect(trendingScore(0, daysAgo(3), NOW)).toBe(0);
    expect(trendingScore(null, daysAgo(3), NOW)).toBe(0);
    expect(
      trendingScore(100, new Date("not-a-date"), NOW),
    ).toBe(0);
  });

  it("treats future publish dates as brand new instead of NaN", () => {
    const score = trendingScore(100, new Date(NOW + DAY_MS), NOW);
    expect(Number.isNaN(score)).toBe(false);
    expect(score).toBeGreaterThan(0);
  });
});

describe("rankTrendingVideos", () => {
  it("orders by score, newest first when nothing has views yet", () => {
    const videos = [
      { id: "old", views_count: 0, created_at: daysAgo(9) },
      { id: "mid", views_count: 0, created_at: daysAgo(4) },
      { id: "new", views_count: 0, created_at: daysAgo(1) },
    ];
    expect(rankTrendingVideos(videos, NOW).map((v) => v.id)).toEqual([
      "new",
      "mid",
      "old",
    ]);
  });

  it("ranks a rising new video above a stale giant and keeps input order untouched", () => {
    const videos = [
      { id: "stale-giant", views_count: 50_000, created_at: daysAgo(300) },
      { id: "rising", views_count: 800, created_at: daysAgo(1) },
      { id: "quiet-new", views_count: 2, created_at: daysAgo(0.5) },
    ];
    const ranked = rankTrendingVideos(videos, NOW).map((v) => v.id);
    expect(ranked[0]).toBe("rising");
    expect(ranked).toContain("stale-giant");
    // Input must not be mutated by the sort.
    expect(videos.map((v) => v.id)).toEqual([
      "stale-giant",
      "rising",
      "quiet-new",
    ]);
  });
});
