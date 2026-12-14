import { NextResponse } from 'next/server';
import {
  checkStockVaultEligibility,
  STOCK_VAULT_PRIVATE_HEADERS,
} from '@/lib/metokens/stock-vault-eligibility';
import {
  getStockDividendStatus,
  type StockDividendStatus,
} from '@/lib/metokens/stockDividendMetadata';

export interface TokenizedStockRecord {
  contractAddress: string;
  symbol: string;
  name: string;
  decimals: number;
  iconUrl: string | null;
  multiplier: number;
  isin: string | null;
  totalSupply: number;
  /** Curated dividend eligibility (never inferred solely from multiplier > 1). */
  paysDividend?: boolean;
  dividendStatus?: StockDividendStatus;
}

interface CoinbaseRawToken {
  contract_address?: string;
  symbol?: string;
  name?: string;
  decimals?: number;
  icon_url?: string;
  multiplier?: number;
  isin?: string;
  total_supply?: number;
  nav_price?: number | string | null;
}

interface CoinbaseCatalogPage {
  tokens?: CoinbaseRawToken[];
  next_page_token?: string | null;
}

const COINBASE_TOKENIZED_STOCKS_URL = 'https://api.coinbase.com/v1/tokenized-stocks';
const MAX_PAGES = 10;

export async function GET(request: Request) {
  const denial = await checkStockVaultEligibility(request);
  if (denial) return denial;

  try {
    const byAddress = new Map<string, TokenizedStockRecord>();
    let pageToken: string | null = null;
    let pagesFetched = 0;

    while (pagesFetched < MAX_PAGES) {
      const url = pageToken
        ? `${COINBASE_TOKENIZED_STOCKS_URL}?page_token=${encodeURIComponent(pageToken)}`
        : COINBASE_TOKENIZED_STOCKS_URL;

      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        next: { revalidate: 300 },
      });

      if (!res.ok) {
        return NextResponse.json(
          { error: `Coinbase Tokenized Stocks API returned ${res.status}`, tokens: [] },
          { status: 502, headers: STOCK_VAULT_PRIVATE_HEADERS }
        );
      }

      const payload = (await res.json()) as CoinbaseCatalogPage;
      const rawTokens = Array.isArray(payload.tokens) ? payload.tokens : [];

      for (const t of rawTokens) {
        if (!t.contract_address || !t.symbol || !t.name) continue;
        // Filter out unlaunched / zero-supply B20 tokens (e.g. registered but unminted tickers)
        if (typeof t.total_supply !== 'number' || t.total_supply <= 0) continue;
        // When nav_price is provided by Coinbase, ignore entries with missing or non-positive NAV
        if (
          t.nav_price !== undefined &&
          (t.nav_price === null || !(Number(t.nav_price) > 0))
        ) {
          continue;
        }
        const key = t.contract_address.toLowerCase();
        if (!byAddress.has(key)) {
          const dividendStatus = getStockDividendStatus(t.symbol);
          byAddress.set(key, {
            contractAddress: t.contract_address,
            symbol: t.symbol,
            name: t.name,
            decimals: typeof t.decimals === 'number' ? t.decimals : 8,
            iconUrl: t.icon_url ?? null,
            multiplier: typeof t.multiplier === 'number' ? t.multiplier : 1,
            isin: t.isin ?? null,
            totalSupply: typeof t.total_supply === 'number' ? t.total_supply : 0,
            paysDividend: dividendStatus === 'pays',
            dividendStatus,
          });
        }
      }

      pagesFetched += 1;
      const nextCursor = payload.next_page_token?.trim() || null;
      if (!nextCursor || nextCursor === pageToken) {
        break;
      }
      pageToken = nextCursor;
    }

    const tokens = Array.from(byAddress.values()).sort((a, b) =>
      a.symbol.localeCompare(b.symbol)
    );

    return NextResponse.json(
      { tokens, count: tokens.length, pagesFetched, source: 'coinbase-tokenize-base' },
      { headers: STOCK_VAULT_PRIVATE_HEADERS }
    );
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : 'Failed to load tokenized stocks',
        tokens: [],
      },
      { status: 500, headers: STOCK_VAULT_PRIVATE_HEADERS }
    );
  }
}
