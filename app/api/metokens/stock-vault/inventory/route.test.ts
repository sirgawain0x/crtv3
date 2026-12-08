import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpRequestError } from 'viem';
import { serverLogger } from '@/lib/utils/logger';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
  scanVaultStockInventory: vi.fn(),
}));

vi.mock('@/lib/metokens/stockVaultInventory', () => ({
  scanVaultStockInventory: mocks.scanVaultStockInventory,
}));

const METOKEN = '0x2222222222222222222222222222222222222222';
const OFF_BASKET = '0xb20000000000000000000000000000000000cafe';

describe('GET /api/metokens/stock-vault/inventory', () => {
  beforeEach(() => {
    mocks.scanVaultStockInventory.mockReset();
  });

  it('rejects missing or invalid meToken address with 400', async () => {
    const res = await GET(
      new Request('https://example.test/api/metokens/stock-vault/inventory?meToken=invalid')
    );
    expect(res.status).toBe(400);
    expect(mocks.scanVaultStockInventory).not.toHaveBeenCalled();
  });

  it('returns indexed per-vault holdings without requiring pilot enrollment headers', async () => {
    mocks.scanVaultStockInventory.mockResolvedValue({
      stocks: [OFF_BASKET],
      historyIncomplete: false,
    });

    const res = await GET(
      new Request(
        `https://example.test/api/metokens/stock-vault/inventory?meToken=${METOKEN}`
      )
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    const body = await res.json();
    expect(body.stocks).toEqual([OFF_BASKET]);
    expect(body.historyIncomplete).toBe(false);
  });

  it('returns 502 with historyIncomplete=true and sanitized logs when scanner throws HttpRequestError with secret URL', async () => {
    const errSpy = vi.spyOn(serverLogger, 'error').mockImplementation(() => {});
    try {
      mocks.scanVaultStockInventory.mockRejectedValue(
        new HttpRequestError({
          url: 'https://base-mainnet.g.alchemy.com/v2/SUPER_SECRET_KEY',
          headers: { Authorization: 'Bearer SECRET_TOKEN' },
          body: { method: 'eth_getLogs' },
          status: 403,
          details: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            error: {
              code: -32600,
              message: 'Unspecified origin not on whitelist.',
            },
          }),
        })
      );

      const res = await GET(
        new Request(
          `https://example.test/api/metokens/stock-vault/inventory?meToken=${METOKEN}`
        )
      );
      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body.stocks).toEqual([]);
      expect(body.historyIncomplete).toBe(true);
      expect(body.error).toBe('Failed to load indexed vault holdings history.');

      const bodyJson = JSON.stringify(body);
      expect(bodyJson).not.toContain('SUPER_SECRET_KEY');
      expect(bodyJson).not.toContain('SECRET_TOKEN');
      expect(bodyJson).not.toContain('Unspecified origin');

      expect(errSpy).toHaveBeenCalledWith(
        expect.stringContaining('method=eth_getLogs httpStatus=403 rpcCode=-32600')
      );
      const logged = errSpy.mock.calls.map((c) => c.join(' ')).join('\n');
      expect(logged).not.toContain('SUPER_SECRET_KEY');
      expect(logged).not.toContain('SECRET_TOKEN');
      expect(logged).not.toContain('alchemy.com');
      expect(logged).not.toContain('Unspecified origin');
    } finally {
      errSpy.mockRestore();
    }
  });

  it('logs sanitized lastRpcError when scanVaultStockInventory returns partial failure', async () => {
    const errSpy = vi.spyOn(serverLogger, 'error').mockImplementation(() => {});
    try {
      mocks.scanVaultStockInventory.mockResolvedValue({
        stocks: [OFF_BASKET],
        historyIncomplete: true,
        lastRpcError: {
          method: 'eth_getBlockByNumber',
          httpStatus: 403,
          rpcCode: -32600,
        },
      });

      const res = await GET(
        new Request(
          `https://example.test/api/metokens/stock-vault/inventory?meToken=${METOKEN}`
        )
      );
      expect(res.status).toBe(200);
      expect(errSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'method=eth_getBlockByNumber httpStatus=403 rpcCode=-32600'
        )
      );
    } finally {
      errSpy.mockRestore();
    }
  });
});
