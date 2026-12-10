/**
 * Curated dividend-payer metadata for Coinbase Tokenized Stocks (B20) on Base.
 *
 * IMPORTANT: Do NOT infer dividend eligibility solely from ERC-8056 `multiplier > 1`.
 * On Base Mainnet, valid dividend payers like MSFTc, KOc, MCDc, LLYc, and AVGOc
 * can read `1.0x` onchain, while stock splits can push `multiplier > 1` on
 * non-dividend stocks. Treat this curated ticker map as the primary source of truth.
 */

export type StockDividendStatus = 'pays' | 'none' | 'unknown';

/** Normalize B20 ticker symbol by stripping the trailing lowercase `c` suffix (e.g., GOOGLc -> GOOGL). */
export function normalizeStockTicker(symbol: string): string {
  const trimmed = symbol.trim();
  if (trimmed.length > 1 && trimmed.endsWith('c')) {
    return trimmed.slice(0, -1).toUpperCase();
  }
  return trimmed.toUpperCase();
}

/**
 * Curated set of normalized equity / ETF tickers known to pay regular dividends.
 * Includes all 5 Chainlink-supported Base B20 dividend stocks (NVDA, GOOGL, META, AAPL, MSFT)
 * plus established dividend-paying stocks and distributing ETFs in the Coinbase catalog.
 */
export const DIVIDEND_PAYING_TICKERS: ReadonlySet<string> = new Set([
  // Base Mainnet Chainlink-verified dividend payers (all 5 with active UniV3 USDC pools)
  'NVDA',
  'GOOGL',
  'GOOG',
  'META',
  'AAPL',
  'MSFT',
  // Additional dividend-paying Tech & Semiconductors
  'AVGO',
  'MU',
  'ORCL',
  'CRM',
  'CSCO',
  'IBM',
  'QCOM',
  'TXN',
  // Consumer & Media dividend payers
  'KO',
  'PEP',
  'MCD',
  'SBUX',
  'NKE',
  'WMT',
  'COST',
  'TGT',
  'DIS',
  // Healthcare dividend payers
  'LLY',
  'UNH',
  'JNJ',
  'PFE',
  'MRK',
  'ABBV',
  'NVO',
  'TMO',
  'AMGN',
  // Finance & Banks dividend payers
  'JPM',
  'BAC',
  'GS',
  'MS',
  'WFC',
  'C',
  'BLK',
  'V',
  'MA',
  'AXP',
  // Auto & Energy dividend payers
  'F',
  'GM',
  'XOM',
  'CVX',
  'OXY',
  'NEE',
  // Distributing ETFs
  'SPY',
  'QQQ',
  'VOO',
  'IVV',
  'IWM',
  'DIA',
  'VTI',
  'TLT',
  'SMH',
]);

/**
 * Curated set of normalized tickers verified as non-dividend, private, or dividend-suspended.
 * Includes all 9 Base Mainnet Chainlink-verified non-dividend B20 tickers.
 */
export const NON_DIVIDEND_TICKERS: ReadonlySet<string> = new Set([
  // Base Mainnet Chainlink-verified non-dividend / private / suspended (9)
  'ANT',
  'AMZN',
  'SPCX',
  'SNDK',
  'CRCL',
  'TSLA',
  'MSTR',
  'INTC', // dividend suspended
  'COIN',
  // Other known non-dividend stocks / commodity trusts
  'NFLX',
  'PLTR',
  'AMD',
  'ARM',
  'SNOW',
  'UBER',
  'SHOP',
  'SPOT',
  'ABNB',
  'RBLX',
  'RDDT',
  'RIVN',
  'HOOD',
  'SQ',
  'XYZ',
  'PYPL',
  'SOFI',
  'AFRM',
  'MARA',
  'RIOT',
  'BRK',
  'GLD',
  'SLV',
]);

export function getStockDividendStatus(symbol: string): StockDividendStatus {
  const ticker = normalizeStockTicker(symbol);
  if (DIVIDEND_PAYING_TICKERS.has(ticker)) return 'pays';
  if (NON_DIVIDEND_TICKERS.has(ticker)) return 'none';
  return 'unknown';
}

/**
 * Returns true if the stock is classified as a dividend payer.
 * Uses the explicit `paysDividend` flag when provided by the API, falling back
 * to the curated ticker list (never inferred from `multiplier > 1`).
 */
export function stockPaysDividend(stock: {
  symbol: string;
  paysDividend?: boolean;
}): boolean {
  if (typeof stock.paysDividend === 'boolean') {
    return stock.paysDividend;
  }
  return getStockDividendStatus(stock.symbol) === 'pays';
}

/**
 * Secondary hint only: whether ERC-8056 multiplier is currently above 1.0x.
 * Do NOT use as a dividend classifier (reflects splits as well as reinvested dividends).
 */
export function hasObservedDistribution(multiplier?: number): boolean {
  return typeof multiplier === 'number' && Number.isFinite(multiplier) && multiplier > 1;
}

/** Format an ERC-8056 multiplier for display (e.g. 1.00054), trimming float noise. */
export function formatDistributionMultiplier(multiplier: number): string {
  return `${Number(multiplier.toFixed(5))}`;
}
