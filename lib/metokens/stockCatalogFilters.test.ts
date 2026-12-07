import { describe, expect, it } from 'vitest';
import {
  classifyStockCategory,
  filterAndSortStockCatalog,
  getAvailableCategories,
  normalizeStockTicker,
} from './stockCatalogFilters';
import type { TokenizedStockRecord } from '@/app/api/metokens/tokenized-stocks/route';

const makeStock = (
  symbol: string,
  name: string,
  address: string,
  totalSupply = 100
): TokenizedStockRecord => ({
  contractAddress: address,
  symbol,
  name,
  decimals: 8,
  iconUrl: null,
  multiplier: 1,
  isin: null,
  totalSupply,
});

describe('stockCatalogFilters', () => {
  const catalog: TokenizedStockRecord[] = [
    makeStock('GOOGLc', 'Alphabet Tokenized Stock', '0x1111', 500),
    makeStock('AAPLc', 'Apple Tokenized Stock', '0x2222', 1200),
    makeStock('SPYc', 'SPDR S&P 500 ETF', '0x3333', 900),
    makeStock('COINc', 'Coinbase Global', '0x4444', 300),
    makeStock('JPMc', 'JPMorgan Chase Bank', '0x5555', 400),
    makeStock('NEWBIOc', 'Nova Therapeutics Bio', '0x6666', 50),
  ];

  it('normalizes trailing B20 c suffix and classifies known + keyword stocks', () => {
    expect(normalizeStockTicker('GOOGLc')).toBe('GOOGL');
    expect(classifyStockCategory(catalog[0])).toBe('tech-ai');
    expect(classifyStockCategory(catalog[2])).toBe('etfs');
    expect(classifyStockCategory(catalog[3])).toBe('crypto-fintech');
    expect(classifyStockCategory(catalog[4])).toBe('finance');
    expect(classifyStockCategory(catalog[5])).toBe('healthcare');
  });

  it('returns only categories represented in the live catalog', () => {
    const ids = getAvailableCategories(catalog).map((c) => c.id);
    expect(ids).toContain('all');
    expect(ids).toContain('tech-ai');
    expect(ids).toContain('etfs');
    expect(ids).toContain('healthcare');
    expect(ids).not.toContain('consumer-media');
  });

  it('sorts approved stocks first, filters by category and availableOnly, and searches category labels', () => {
    const approved = new Set(['0x1111', '0x5555']);

    const availableFirst = filterAndSortStockCatalog({
      catalog,
      approvedStockSet: approved,
      isFacetInstalled: true,
      category: 'all',
      availableOnly: false,
      searchQuery: '',
      sortBy: 'available-first',
    });
    expect(availableFirst.slice(0, 2).map((s) => s.symbol)).toEqual([
      'GOOGLc',
      'JPMc',
    ]);

    const onlyAvailableTech = filterAndSortStockCatalog({
      catalog,
      approvedStockSet: approved,
      isFacetInstalled: true,
      category: 'tech-ai',
      availableOnly: true,
      searchQuery: '',
      sortBy: 'a-z',
    });
    expect(onlyAvailableTech.map((s) => s.symbol)).toEqual(['GOOGLc']);

    const byPopular = filterAndSortStockCatalog({
      catalog,
      approvedStockSet: approved,
      isFacetInstalled: true,
      category: 'all',
      availableOnly: false,
      searchQuery: '',
      sortBy: 'popular',
    });
    expect(byPopular[0].symbol).toBe('AAPLc');
  });
});
