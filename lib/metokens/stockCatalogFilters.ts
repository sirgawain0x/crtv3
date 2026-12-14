import type { TokenizedStockRecord } from '@/app/api/metokens/tokenized-stocks/route';
import {
  normalizeStockTicker,
  stockPaysDividend,
} from './stockDividendMetadata';

export { normalizeStockTicker, stockPaysDividend };

export type StockCategoryId =
  | 'all'
  | 'dividends'
  | 'tech-ai'
  | 'etfs'
  | 'crypto-fintech'
  | 'consumer-media'
  | 'auto-energy'
  | 'finance'
  | 'healthcare'
  | 'other';

export type StockSortOption =
  | 'available-first'
  | 'dividends-first'
  | 'popular'
  | 'a-z';

export interface StockCategoryDefinition {
  id: StockCategoryId;
  label: string;
}

export const STOCK_CATEGORIES: readonly StockCategoryDefinition[] = [
  { id: 'all', label: 'All' },
  { id: 'dividends', label: 'Dividends' },
  { id: 'tech-ai', label: 'Tech & AI' },
  { id: 'etfs', label: 'ETFs & Indexes' },
  { id: 'crypto-fintech', label: 'Crypto & Fintech' },
  { id: 'consumer-media', label: 'Consumer & Media' },
  { id: 'auto-energy', label: 'Auto & Energy' },
  { id: 'finance', label: 'Finance & Banks' },
  { id: 'healthcare', label: 'Healthcare' },
  { id: 'other', label: 'Other' },
] as const;

const SYMBOL_CATEGORY_MAP: Record<
  string,
  Exclude<StockCategoryId, 'all' | 'dividends' | 'other'>
> = {
  // Tech & AI
  GOOGL: 'tech-ai',
  GOOG: 'tech-ai',
  AAPL: 'tech-ai',
  MSFT: 'tech-ai',
  NVDA: 'tech-ai',
  META: 'tech-ai',
  AMZN: 'tech-ai',
  PLTR: 'tech-ai',
  AMD: 'tech-ai',
  INTC: 'tech-ai',
  ORCL: 'tech-ai',
  CRM: 'tech-ai',
  AVGO: 'tech-ai',
  ARM: 'tech-ai',
  SNOW: 'tech-ai',
  CSCO: 'tech-ai',
  IBM: 'tech-ai',
  QCOM: 'tech-ai',
  MU: 'tech-ai',
  SHOP: 'tech-ai',
  UBER: 'tech-ai',
  APP: 'tech-ai',
  // ETFs & Indexes
  SPY: 'etfs',
  QQQ: 'etfs',
  VOO: 'etfs',
  IVV: 'etfs',
  IWM: 'etfs',
  DIA: 'etfs',
  VTI: 'etfs',
  GLD: 'etfs',
  SLV: 'etfs',
  TLT: 'etfs',
  ARKK: 'etfs',
  SMH: 'etfs',
  // Crypto & Fintech
  COIN: 'crypto-fintech',
  HOOD: 'crypto-fintech',
  MSTR: 'crypto-fintech',
  SQ: 'crypto-fintech',
  XYZ: 'crypto-fintech',
  PYPL: 'crypto-fintech',
  SOFI: 'crypto-fintech',
  AFRM: 'crypto-fintech',
  MARA: 'crypto-fintech',
  RIOT: 'crypto-fintech',
  CRCL: 'crypto-fintech',
  // Consumer & Media
  NFLX: 'consumer-media',
  DIS: 'consumer-media',
  SPOT: 'consumer-media',
  NKE: 'consumer-media',
  SBUX: 'consumer-media',
  MCD: 'consumer-media',
  WMT: 'consumer-media',
  COST: 'consumer-media',
  TGT: 'consumer-media',
  KO: 'consumer-media',
  PEP: 'consumer-media',
  ABNB: 'consumer-media',
  RBLX: 'consumer-media',
  RDDT: 'consumer-media',
  // Auto & Energy
  TSLA: 'auto-energy',
  RIVN: 'auto-energy',
  F: 'auto-energy',
  GM: 'auto-energy',
  XOM: 'auto-energy',
  CVX: 'auto-energy',
  OXY: 'auto-energy',
  NEE: 'auto-energy',
  // Finance & Banks
  JPM: 'finance',
  BAC: 'finance',
  GS: 'finance',
  MS: 'finance',
  WFC: 'finance',
  C: 'finance',
  BLK: 'finance',
  BRK: 'finance',
  V: 'finance',
  MA: 'finance',
  AXP: 'finance',
  RKT: 'finance',
  // Healthcare
  LLY: 'healthcare',
  UNH: 'healthcare',
  JNJ: 'healthcare',
  PFE: 'healthcare',
  MRK: 'healthcare',
  ABBV: 'healthcare',
  NVO: 'healthcare',
  TMO: 'healthcare',
  AMGN: 'healthcare',
};

export function classifyStockCategory(
  stock: Pick<TokenizedStockRecord, 'symbol' | 'name'>
): Exclude<StockCategoryId, 'all' | 'dividends'> {
  const baseTicker = normalizeStockTicker(stock.symbol);
  if (SYMBOL_CATEGORY_MAP[baseTicker]) {
    return SYMBOL_CATEGORY_MAP[baseTicker];
  }

  const nameLower = stock.name.toLowerCase();
  if (
    nameLower.includes('etf') ||
    nameLower.includes('index') ||
    nameLower.includes('s&p') ||
    nameLower.includes('nasdaq') ||
    nameLower.includes('trust')
  ) {
    return 'etfs';
  }
  if (
    nameLower.includes('bank') ||
    nameLower.includes('financial') ||
    nameLower.includes('capital') ||
    nameLower.includes('mortgage') ||
    nameLower.includes('insurance')
  ) {
    return 'finance';
  }
  if (
    nameLower.includes('pharma') ||
    nameLower.includes('health') ||
    nameLower.includes('bio') ||
    nameLower.includes('medical') ||
    nameLower.includes('therapeutics')
  ) {
    return 'healthcare';
  }
  if (
    nameLower.includes('energy') ||
    nameLower.includes('oil') ||
    nameLower.includes('motor') ||
    nameLower.includes('automotive') ||
    nameLower.includes('solar')
  ) {
    return 'auto-energy';
  }
  if (
    nameLower.includes('crypto') ||
    nameLower.includes('bitcoin') ||
    nameLower.includes('payments') ||
    nameLower.includes('fintech')
  ) {
    return 'crypto-fintech';
  }
  if (
    nameLower.includes('semiconductor') ||
    nameLower.includes('software') ||
    nameLower.includes('tech') ||
    nameLower.includes('cloud') ||
    nameLower.includes('ai ')
  ) {
    return 'tech-ai';
  }
  if (
    nameLower.includes('entertainment') ||
    nameLower.includes('media') ||
    nameLower.includes('retail') ||
    nameLower.includes('foods') ||
    nameLower.includes('beverage')
  ) {
    return 'consumer-media';
  }

  return 'other';
}

export interface FilterStockCatalogOptions {
  catalog: TokenizedStockRecord[];
  approvedStockSet: Set<string>;
  isFacetInstalled: boolean;
  category: StockCategoryId;
  availableOnly: boolean;
  dividendOnly?: boolean;
  searchQuery: string;
  sortBy: StockSortOption;
}

export function getAvailableCategories(
  catalog: TokenizedStockRecord[]
): StockCategoryDefinition[] {
  const present = new Set<StockCategoryId>(['all']);
  for (const stock of catalog) {
    if (stockPaysDividend(stock)) {
      present.add('dividends');
    }
    present.add(classifyStockCategory(stock));
  }
  return STOCK_CATEGORIES.filter((cat) => present.has(cat.id));
}

export function filterAndSortStockCatalog({
  catalog,
  approvedStockSet,
  isFacetInstalled,
  category,
  availableOnly,
  dividendOnly = false,
  searchQuery,
  sortBy,
}: FilterStockCatalogOptions): TokenizedStockRecord[] {
  const q = searchQuery.trim().toLowerCase();

  const filtered = catalog.filter((stock) => {
    const isApproved =
      !isFacetInstalled ||
      approvedStockSet.has(stock.contractAddress.toLowerCase());
    if (availableOnly && !isApproved) {
      return false;
    }
    const paysDiv = stockPaysDividend(stock);
    if ((dividendOnly || category === 'dividends') && !paysDiv) {
      return false;
    }
    if (
      category !== 'all' &&
      category !== 'dividends' &&
      classifyStockCategory(stock) !== category
    ) {
      return false;
    }
    if (q) {
      const catLabel =
        STOCK_CATEGORIES.find((c) => c.id === classifyStockCategory(stock))
          ?.label.toLowerCase() ?? '';
      return (
        stock.symbol.toLowerCase().includes(q) ||
        stock.name.toLowerCase().includes(q) ||
        catLabel.includes(q) ||
        (paysDiv && 'dividends'.includes(q))
      );
    }
    return true;
  });

  return [...filtered].sort((a, b) => {
    if (sortBy === 'dividends-first') {
      const aDiv = stockPaysDividend(a) ? 1 : 0;
      const bDiv = stockPaysDividend(b) ? 1 : 0;
      if (aDiv !== bDiv) return bDiv - aDiv;
      if (isFacetInstalled) {
        const aApproved = approvedStockSet.has(a.contractAddress.toLowerCase())
          ? 1
          : 0;
        const bApproved = approvedStockSet.has(b.contractAddress.toLowerCase())
          ? 1
          : 0;
        if (aApproved !== bApproved) return bApproved - aApproved;
      }
    }
    if (sortBy === 'available-first' && isFacetInstalled) {
      const aApproved = approvedStockSet.has(a.contractAddress.toLowerCase())
        ? 1
        : 0;
      const bApproved = approvedStockSet.has(b.contractAddress.toLowerCase())
        ? 1
        : 0;
      if (aApproved !== bApproved) return bApproved - aApproved;
    }
    if (sortBy === 'popular') {
      const supplyDiff = (b.totalSupply || 0) - (a.totalSupply || 0);
      if (supplyDiff !== 0) return supplyDiff;
    }
    return a.symbol.localeCompare(b.symbol);
  });
}
