'use client';

import { useEffect, useState } from 'react';
import type { StockVaultAuthHeaders } from './useStockVaultEligibility';
import type { TokenizedStockRecord } from '@/app/api/metokens/tokenized-stocks/route';

export type { TokenizedStockRecord };

interface CatalogResult {
  headers: StockVaultAuthHeaders;
  stocks: TokenizedStockRecord[];
  error: string | null;
}

const EMPTY_STOCKS: TokenizedStockRecord[] = [];

export function useTokenizedStocks(authHeaders: StockVaultAuthHeaders | null) {
  const [result, setResult] = useState<CatalogResult | null>(null);

  useEffect(() => {
    if (!authHeaders) return;

    const controller = new AbortController();
    async function loadCatalog(headers: StockVaultAuthHeaders) {
      try {
        const response = await fetch('/api/metokens/tokenized-stocks', {
          headers,
          cache: 'no-store',
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? 'Failed to fetch tokenized stocks');
        if (!controller.signal.aborted) {
          setResult({ headers, stocks: Array.isArray(data.tokens) ? data.tokens : [], error: null });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setResult({
            headers,
            stocks: EMPTY_STOCKS,
            error: error instanceof Error ? error.message : 'Failed to fetch tokenized stocks',
          });
        }
      }
    }

    void loadCatalog(authHeaders);
    return () => controller.abort();
  }, [authHeaders]);

  const currentResult = authHeaders && result?.headers === authHeaders ? result : null;
  return {
    stocks: currentResult?.stocks ?? EMPTY_STOCKS,
    loading: !!authHeaders && !currentResult,
    error: currentResult?.error ?? null,
  };
}
