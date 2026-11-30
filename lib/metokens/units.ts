/**
 * Unit helpers for MeToken market data.
 *
 * The `metokens.total_supply` column is legacy-mixed: older rows (and the daily
 * cron) store an 18-decimal wei string such as "8157198948020651867", while some
 * writers store whole tokens such as 8.157. Everything downstream (price, 24h
 * change, charts) needs whole tokens, so normalise in one place instead of
 * scattering `formatEther` calls.
 *
 * `metoken_transactions.amount` and `.collateral_amount` are already whole units
 * (tokens / stablecoin USD) and must NOT be passed through `formatEther`.
 */
const WEI_THRESHOLD = 1e9;

/** Convert a `metokens.total_supply` value (wei string or whole tokens) to tokens. */
export function meTokenSupplyToHuman(value: unknown): number {
  const raw = typeof value === 'string' ? Number(value) : Number(value ?? 0);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return raw > WEI_THRESHOLD ? raw / 1e18 : raw;
}

/** Coerce a database numeric/text value to a finite number (0 on bad input). */
export function toFiniteNumber(value: unknown): number {
  const raw = typeof value === 'string' ? Number(value) : Number(value ?? 0);
  return Number.isFinite(raw) ? raw : 0;
}

/** Price per MeToken given vault TVL in USD and supply in tokens. */
export function priceFromTvl(tvlUsd: number, supplyTokens: number): number {
  return supplyTokens > 0 ? tvlUsd / supplyTokens : 0;
}
