import { describe, expect, it } from 'vitest';
import {
  formatDistributionMultiplier,
  getStockDividendStatus,
  hasObservedDistribution,
  normalizeStockTicker,
  stockPaysDividend,
} from './stockDividendMetadata';

describe('stockDividendMetadata', () => {
  it('normalizes B20 tickers by stripping the trailing c suffix', () => {
    expect(normalizeStockTicker('GOOGLc')).toBe('GOOGL');
    expect(normalizeStockTicker('msftc')).toBe('MSFT');
    expect(normalizeStockTicker('BRK.Bc')).toBe('BRK.B');
  });

  it('classifies curated payers, non-payers, and unknowns', () => {
    expect(getStockDividendStatus('MSFTc')).toBe('pays');
    expect(getStockDividendStatus('ORCLc')).toBe('pays');
    expect(getStockDividendStatus('KOc')).toBe('pays');
    expect(getStockDividendStatus('TSLAc')).toBe('none');
    expect(getStockDividendStatus('INTCc')).toBe('none');
    expect(getStockDividendStatus('AMDc')).toBe('none');
    expect(getStockDividendStatus('PLTRc')).toBe('none');
    expect(getStockDividendStatus('NFLXc')).toBe('none');
    expect(getStockDividendStatus('NOWc')).toBe('none');
    expect(getStockDividendStatus('SOMETHINGELSEc')).toBe('unknown');
  });

  it('prefers the explicit API flag over the curated list', () => {
    expect(stockPaysDividend({ symbol: 'MSFTc' })).toBe(true);
    expect(stockPaysDividend({ symbol: 'MSFTc', paysDividend: false })).toBe(
      false
    );
    expect(stockPaysDividend({ symbol: 'TSLAc', paysDividend: true })).toBe(
      true
    );
  });

  it('treats any finite multiplier above 1 as an observed distribution', () => {
    expect(hasObservedDistribution(1.00054)).toBe(true);
    expect(hasObservedDistribution(8)).toBe(true);
    expect(hasObservedDistribution(1)).toBe(false);
    expect(hasObservedDistribution(undefined)).toBe(false);
    expect(hasObservedDistribution(Number.NaN)).toBe(false);
  });

  it('formats multipliers compactly for display', () => {
    expect(formatDistributionMultiplier(1.0005379395763694)).toBe('1.00054');
    expect(formatDistributionMultiplier(1.558821201905387)).toBe('1.55882');
    expect(formatDistributionMultiplier(1)).toBe('1');
  });
});
