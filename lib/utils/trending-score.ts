/**
 * Trending score for the homepage carousel.
 *
 * Score = views / (age in days + 2) ^ 1.2
 *
 * A new video that earns views rises fast, an old video with many lifetime
 * views sinks slowly, and videos with no views at all keep newest-first order
 * through the created_at tiebreak in {@link rankTrendingVideos}.
 */

export interface TrendingCandidate {
  views_count: number | null;
  created_at: Date | string | number;
}

export const TRENDING_GRAVITY = 1.2;
export const TRENDING_AGE_OFFSET_DAYS = 2;

const DAY_MS = 86_400_000;

function ageInDays(createdAt: Date | string | number, nowMs: number): number {
  const createdMs = new Date(createdAt).getTime();
  if (Number.isNaN(createdMs)) return Number.POSITIVE_INFINITY;
  return Math.max(0, (nowMs - createdMs) / DAY_MS);
}

export function trendingScore(
  views: number | null,
  createdAt: Date | string | number,
  nowMs: number = Date.now(),
): number {
  const safeViews = typeof views === "number" && views > 0 ? views : 0;
  if (safeViews === 0) return 0;
  const age = ageInDays(createdAt, nowMs);
  if (!Number.isFinite(age)) return 0;
  return safeViews / Math.pow(age + TRENDING_AGE_OFFSET_DAYS, TRENDING_GRAVITY);
}

/**
 * Rank videos by trending score (highest first). Ties — including the
 * all-zero-views case — fall back to newest first. Never mutates the input.
 */
export function rankTrendingVideos<T extends TrendingCandidate>(
  videos: T[],
  nowMs: number = Date.now(),
): T[] {
  return [...videos].sort((a, b) => {
    const scoreDiff =
      trendingScore(b.views_count, b.created_at, nowMs) -
      trendingScore(a.views_count, a.created_at, nowMs);
    if (scoreDiff !== 0) return scoreDiff;
    return (
      new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
  });
}
