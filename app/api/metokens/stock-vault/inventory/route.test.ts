import { beforeEach, describe, expect, it, vi } from 'vitest';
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

  it('returns 502 with historyIncomplete=true when scanner throws', async () => {
    mocks.scanVaultStockInventory.mockRejectedValue(new Error('rpc down'));

    const res = await GET(
      new Request(
        `https://example.test/api/metokens/stock-vault/inventory?meToken=${METOKEN}`
      )
    );
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.stocks).toEqual([]);
    expect(body.historyIncomplete).toBe(true);
  });
});
