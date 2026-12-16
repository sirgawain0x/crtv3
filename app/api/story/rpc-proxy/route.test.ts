import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
const access = vi.hoisted(() => vi.fn());
vi.mock('@/lib/middleware/platformApiAccess', () => ({ requirePlatformApiAccess: access }));
import { POST } from './route';
beforeEach(() => { access.mockResolvedValue({ allowed: true, tier: 'internal' }); vi.stubGlobal('fetch', vi.fn()); });
afterEach(() => vi.unstubAllGlobals());
const rpc = (body: unknown) => new NextRequest('https://tv.creativeplatform.xyz/api/story/rpc-proxy', { method: 'POST', body: JSON.stringify(body) });
describe('Story RPC cost boundary', () => {
  it('requires access before any upstream RPC', async () => {
    access.mockResolvedValue({ allowed: false, response: NextResponse.json({}, { status: 402 }) });
    expect((await POST(rpc({ method: 'eth_chainId', params: [] }))).status).toBe(402);
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(['debug_traceTransaction', 'alchemy_requestGasAndPaymasterAndData', 'eth_getLogs'])('blocks costly or sponsorship method %s', async (method) => {
    expect((await POST(rpc({ method, params: [] }))).status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('rejects batch requests and oversized calls', async () => {
    expect((await POST(rpc([{ method: 'eth_chainId', params: [] }]))).status).toBe(400);
    expect((await POST(rpc({ method: 'eth_call', params: ['a'.repeat(65_536)] }))).status).toBe(413);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('falls back to public Story mainnet RPC when configured Alchemy URL returns 401', async () => {
    const prevNetwork = process.env.NEXT_PUBLIC_STORY_NETWORK;
    const prevRpcUrl = process.env.STORY_RPC_URL;
    process.env.NEXT_PUBLIC_STORY_NETWORK = 'mainnet';
    process.env.STORY_RPC_URL = 'https://story-mainnet.g.alchemy.com/v2/stale-key';

    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'Must be authenticated!' } }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x5ea' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    try {
      const res = await POST(rpc({ method: 'eth_chainId', params: [] }));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 1, result: '0x5ea' });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[0]?.[0]).toBe('https://story-mainnet.g.alchemy.com/v2/stale-key');
      expect(fetchMock.mock.calls[1]?.[0]).toBe('https://mainnet.storyrpc.io');
    } finally {
      if (prevNetwork === undefined) delete process.env.NEXT_PUBLIC_STORY_NETWORK;
      else process.env.NEXT_PUBLIC_STORY_NETWORK = prevNetwork;
      if (prevRpcUrl === undefined) delete process.env.STORY_RPC_URL;
      else process.env.STORY_RPC_URL = prevRpcUrl;
    }
  });
});
