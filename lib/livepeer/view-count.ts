/**
 * Merge stored and Livepeer view counts without decreasing stored values.
 * Used by read and sync routes so cron/API misreads cannot zero out history.
 */
export function mergeViewCounts(stored: number, livepeer: number): number {
  return Math.max(stored ?? 0, livepeer ?? 0);
}

export function sumLivepeerViewMetrics(metrics: {
  viewCount?: number;
  legacyViewCount?: number;
}): number {
  return (metrics.viewCount ?? 0) + (metrics.legacyViewCount ?? 0);
}

export type ViewCountSource = 'livepeer' | 'frameworks' | 'database' | 'merged';

export function resolveViewCountSource(
  providerTotal: number,
  dbViewCount: number,
  providerSource: 'livepeer' | 'frameworks' = 'livepeer',
): ViewCountSource {
  if (providerTotal > 0 && dbViewCount > 0 && providerTotal !== dbViewCount) {
    return 'merged';
  }
  if (providerTotal > 0 && providerTotal >= dbViewCount) return providerSource;
  if (dbViewCount > 0) return 'database';
  return 'merged';
}
