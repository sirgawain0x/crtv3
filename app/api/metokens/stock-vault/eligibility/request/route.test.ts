import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';

const {
  verifyAccessToken,
  getPrivyUser,
  checkBotIdDeepMock,
  rateLimitMock,
  supabaseServiceRef,
} = vi.hoisted(() => ({
  verifyAccessToken: vi.fn(),
  getPrivyUser: vi.fn(),
  checkBotIdDeepMock: vi.fn(async () => ({ isBot: false })),
  rateLimitMock: vi.fn(async () => null),
  supabaseServiceRef: { value: null as unknown },
}));

vi.mock('@/lib/middleware/botIdGuard', () => ({
  checkBotIdDeep: checkBotIdDeepMock,
}));

vi.mock('@/lib/middleware/rateLimit', () => ({
  rateLimiters: { standard: rateLimitMock },
}));

vi.mock('@/lib/sdk/privy/client', () => ({
  getPrivyClient: () => ({
    utils: () => ({ auth: () => ({ verifyAccessToken }) }),
    users: () => ({ _get: getPrivyUser }),
  }),
}));

vi.mock('@/lib/sdk/supabase/service', () => ({
  get supabaseService() {
    return supabaseServiceRef.value;
  },
}));

const USER_ID = 'did:privy:cmqs5tgfd00a20ck1xy2mfhcp';
const EMBEDDED_WALLET = '0x1111111111111111111111111111111111111111';
const METOKEN = '0x2222222222222222222222222222222222222222';

function makeRequest(options?: {
  country?: string;
  token?: string;
  body?: string;
}) {
  const headers = new Headers();
  if (options?.country !== undefined) headers.set('x-vercel-ip-country', options.country);
  if (options?.token !== '') headers.set('Authorization', `Bearer ${options?.token ?? 'test-token'}`);
  if (options?.body !== undefined) headers.set('Content-Type', 'application/json');
  return new NextRequest('https://example.test/api/metokens/stock-vault/eligibility/request', {
    method: 'POST',
    headers,
    body: options?.body,
  });
}

describe('POST /api/metokens/stock-vault/eligibility/request', () => {
  let rpcMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('STOCK_VAULT_ALLOWED_COUNTRIES', 'DE, GB');
    checkBotIdDeepMock.mockResolvedValue({ isBot: false });
    rateLimitMock.mockResolvedValue(null);
    verifyAccessToken.mockReset().mockResolvedValue({ user_id: USER_ID });
    getPrivyUser.mockReset().mockResolvedValue({
      id: USER_ID,
      linked_accounts: [
        {
          type: 'wallet',
          wallet_client_type: 'privy',
          connector_type: 'embedded',
          chain_type: 'ethereum',
          address: EMBEDDED_WALLET,
        },
      ],
    });
    rpcMock = vi.fn().mockResolvedValue({
      data: [
        {
          privy_user_id: USER_ID,
          status: 'requested',
          requested_country: 'DE',
          wallet_address: EMBEDDED_WALLET,
          me_token_address: METOKEN,
          created: true,
        },
      ],
      error: null,
    });
    supabaseServiceRef.value = { rpc: rpcMock };
  });

  afterEach(() => {
    supabaseServiceRef.value = null;
    vi.unstubAllEnvs();
  });

  it('rejects bots and US/unsupported locations before writing to Supabase', async () => {
    checkBotIdDeepMock.mockResolvedValueOnce({ isBot: true });
    expect((await POST(makeRequest({ country: 'DE' }))).status).toBe(403);
    expect(rpcMock).not.toHaveBeenCalled();

    expect((await POST(makeRequest({ country: 'US' }))).status).toBe(403);
    expect((await POST(makeRequest({ country: 'FR' }))).status).toBe(403);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it('requires a verified Privy access token', async () => {
    const res = await POST(makeRequest({ country: 'DE', token: '' }));
    expect(res.status).toBe(401);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it('validates meTokenAddress when provided', async () => {
    const res = await POST(
      makeRequest({ country: 'DE', body: JSON.stringify({ meTokenAddress: 'not-an-address' }) })
    );
    expect(res.status).toBe(400);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it('creates a new waitlist request using server-verified Privy DID and edge country (ignoring spoofed body fields)', async () => {
    const res = await POST(
      makeRequest({
        country: 'DE',
        body: JSON.stringify({
          privyUserId: 'did:privy:spoofed',
          status: 'approved',
          country: 'GB',
          meTokenAddress: METOKEN,
        }),
      })
    );
    expect(res.status).toBe(201);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await res.json()).toEqual({
      inviteStatus: 'requested',
      requestedCountry: 'DE',
      created: true,
    });
    expect(rpcMock).toHaveBeenCalledWith('request_stock_vault_pilot_invite', {
      p_privy_user_id: USER_ID,
      p_requested_country: 'DE',
      p_wallet_address: EMBEDDED_WALLET,
      p_me_token_address: METOKEN,
    });
  });

  it('is idempotent on repeat requests and preserves concurrent admin approved decisions', async () => {
    rpcMock.mockResolvedValueOnce({
      data: [
        {
          privy_user_id: USER_ID,
          status: 'requested',
          requested_country: 'DE',
          wallet_address: EMBEDDED_WALLET,
          me_token_address: null,
          created: false,
        },
      ],
      error: null,
    });
    const repeatRes = await POST(makeRequest({ country: 'DE' }));
    expect(repeatRes.status).toBe(200);
    expect(await repeatRes.json()).toMatchObject({ inviteStatus: 'requested', created: false });

    rpcMock.mockResolvedValueOnce({
      data: [
        {
          privy_user_id: USER_ID,
          status: 'approved',
          requested_country: 'DE',
          wallet_address: EMBEDDED_WALLET,
          me_token_address: null,
          created: false,
        },
      ],
      error: null,
    });
    const approvedRes = await POST(makeRequest({ country: 'DE' }));
    expect(approvedRes.status).toBe(200);
    expect(await approvedRes.json()).toMatchObject({ inviteStatus: 'approved', created: false });
  });

  it.each(['rejected', 'revoked'] as const)(
    'does not allow %s accounts to reset status to requested',
    async (status) => {
      rpcMock.mockResolvedValueOnce({
        data: [
          {
            privy_user_id: USER_ID,
            status,
            requested_country: 'DE',
            wallet_address: EMBEDDED_WALLET,
            me_token_address: null,
            created: false,
          },
        ],
        error: null,
      });

      const res = await POST(makeRequest({ country: 'DE' }));
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        code: 'INVITE_DENIED',
        inviteStatus: status,
      });
    }
  );
});
