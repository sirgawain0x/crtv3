import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from './route';

const { getPrivyUserId } = vi.hoisted(() => ({ getPrivyUserId: vi.fn() }));

vi.mock('@/lib/auth/privy-server-auth', () => ({
  getPrivyUserId,
}));

const userId = 'did:privy:invited';
const request = (country: string) => new Request('https://example.test/api/metokens/tokenized-stocks', {
  headers: { 'x-vercel-ip-country': country },
});

describe('GET /api/metokens/tokenized-stocks', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('STOCK_VAULT_ALLOWED_COUNTRIES', 'GB');
    vi.stubEnv('STOCK_VAULT_ALLOWED_PRIVY_USER_IDS', userId);
    getPrivyUserId.mockReset().mockResolvedValue(userId);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('blocks US requests before looking up the catalog', async () => {
    global.fetch = vi.fn();
    const response = await GET(request('US'));
    expect(response.status).toBe(403);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('follows next_page_token pagination, deduplicates, and sorts records', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          tokens: [
            {
              contract_address: '0xb2000000000000000000001e800a7f5189430cD0',
              symbol: 'TSLAc',
              name: 'Tesla, Inc.',
              decimals: 8,
              icon_url: 'https://example.com/tsla.png',
              multiplier: 1,
              isin: 'US88160R1014',
              total_supply: 1000,
            },
          ],
          next_page_token: 'cursor-page-2',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          tokens: [
            {
              contract_address: '0xb2000000000000000000002D0BA3164cc74f58B7',
              symbol: 'GOOGLc',
              name: 'Alphabet Inc.',
              decimals: 8,
              icon_url: 'https://example.com/googl.png',
              multiplier: 1.000377,
              isin: 'US02079K3059',
              total_supply: 2000,
            },
          ],
          next_page_token: '',
        }),
      }) as unknown as typeof fetch;

    const response = await GET(request('GB'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    const body = await response.json();
    expect(body.pagesFetched).toBe(2);
    expect(body.count).toBe(2);
    expect(body.tokens[0].symbol).toBe('GOOGLc');
    expect(body.tokens[0].multiplier).toBeCloseTo(1.000377);
    expect(body.tokens[0].paysDividend).toBe(true);
    expect(body.tokens[0].dividendStatus).toBe('pays');
    expect(body.tokens[1].symbol).toBe('TSLAc');
    expect(body.tokens[1].paysDividend).toBe(false);
    expect(body.tokens[1].dividendStatus).toBe('none');
  });

  it('classifies MSFTc (1.0x multiplier) as dividend-paying and does not infer dividends from multiplier > 1', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        tokens: [
          {
            contract_address: '0xb200000000000000000000000000000000000001',
            symbol: 'MSFTc',
            name: 'Microsoft Corporation',
            decimals: 8,
            multiplier: 1,
            total_supply: 500,
          },
          {
            contract_address: '0xb200000000000000000000000000000000000002',
            symbol: 'AMZNc',
            name: 'Amazon.com, Inc.',
            decimals: 8,
            multiplier: 2, // split-like multiplier on a non-dividend stock
            total_supply: 500,
          },
        ],
        next_page_token: '',
      }),
    }) as unknown as typeof fetch;

    const response = await GET(request('GB'));
    expect(response.status).toBe(200);
    const body = await response.json();
    const bySymbol = Object.fromEntries(
      body.tokens.map((t: { symbol: string }) => [t.symbol, t])
    );
    expect(bySymbol.MSFTc.paysDividend).toBe(true);
    expect(bySymbol.MSFTc.dividendStatus).toBe('pays');
    expect(bySymbol.AMZNc.paysDividend).toBe(false);
    expect(bySymbol.AMZNc.dividendStatus).toBe('none');
  });

  it('returns 502 when Coinbase API responds with an error status', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
    }) as unknown as typeof fetch;

    const response = await GET(request('GB'));
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body.tokens).toEqual([]);
    expect(body.error).toContain('503');
  });

  it('filters out zero-supply unlaunched tokens and entries with missing or zero nav_price', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        tokens: [
          {
            contract_address: '0xb2000000000000000000002D0BA3164cc74f58B7',
            symbol: 'GOOGLc',
            name: 'Alphabet Inc.',
            decimals: 8,
            multiplier: 1,
            total_supply: 500,
            nav_price: 185.5,
          },
          {
            contract_address: '0xb20000000000000000000000000000000000c014',
            symbol: 'COINc',
            name: 'Coinbase Global',
            decimals: 8,
            multiplier: 1,
            total_supply: 0,
            nav_price: 210,
          },
          {
            contract_address: '0xb20000000000000000000000000000000000147c',
            symbol: 'INTCc',
            name: 'Intel Corp',
            decimals: 8,
            multiplier: 1,
            total_supply: 100,
            nav_price: null,
          },
        ],
        next_page_token: '',
      }),
    }) as unknown as typeof fetch;

    const response = await GET(request('GB'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.count).toBe(1);
    expect(body.tokens.map((t: { symbol: string }) => t.symbol)).toEqual(['GOOGLc']);
  });
});
