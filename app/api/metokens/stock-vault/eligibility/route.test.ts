import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const { verifyAccessToken, supabaseServiceRef } = vi.hoisted(() => ({
  verifyAccessToken: vi.fn(),
  supabaseServiceRef: { value: null as unknown },
}));

vi.mock('@/lib/sdk/privy/client', () => ({
  getPrivyClient: () => ({ utils: () => ({ auth: () => ({ verifyAccessToken }) }) }),
}));

vi.mock('@/lib/sdk/supabase/service', () => ({
  get supabaseService() {
    return supabaseServiceRef.value;
  },
}));

const invitedUser = 'did:privy:invited';
const uninvitedUser = 'did:privy:uninvited';

function request(country?: string, token = 'test-token', claimedUser = uninvitedUser) {
  const headers = new Headers({ 'x-privy-user-id': claimedUser });
  if (country !== undefined) headers.set('x-vercel-ip-country', country);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return new Request('https://example.test/api/metokens/stock-vault/eligibility', { headers });
}

function createSupabaseInviteReadMock(result: { data: unknown; error: unknown }) {
  const maybeSingle = vi.fn().mockResolvedValue(result);
  const eq = vi.fn(() => ({ maybeSingle }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  return { client: { from }, from, select, eq, maybeSingle };
}

describe('Stock Vault eligibility', () => {
  beforeEach(() => {
    supabaseServiceRef.value = null;
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('STOCK_VAULT_ALLOWED_COUNTRIES', 'gb, US, PR');
    vi.stubEnv('STOCK_VAULT_ALLOWED_PRIVY_USER_IDS', ` , ${invitedUser} , `);
    verifyAccessToken.mockReset().mockResolvedValue({ user_id: invitedUser });
  });

  afterEach(() => {
    supabaseServiceRef.value = null;
    vi.unstubAllEnvs();
  });

  it.each(['STOCK_VAULT_ALLOWED_COUNTRIES', 'STOCK_VAULT_ALLOWED_PRIVY_USER_IDS'])(
    'keeps enrollment closed when %s is missing',
    async (name) => {
      vi.stubEnv(name, undefined);
      const response = await GET(request('GB'));
      expect(response.status).toBe(403);
      expect(verifyAccessToken).not.toHaveBeenCalled();
    }
  );

  it.each(['US', 'PR', 'FR', 'GB, US', undefined])('denies location %s', async (country) => {
    const response = await GET(request(country));
    expect(response.status).toBe(403);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(verifyAccessToken).not.toHaveBeenCalled();
  });

  it('denies a country header without trusted Vercel hosting', async () => {
    vi.stubEnv('VERCEL', undefined);
    expect((await GET(request('GB'))).status).toBe(403);
    expect(verifyAccessToken).not.toHaveBeenCalled();
  });

  it('denies an uninvited account even when a request header claims an invited ID', async () => {
    verifyAccessToken.mockResolvedValue({ user_id: uninvitedUser });
    expect((await GET(request('GB', 'test-token', invitedUser))).status).toBe(403);
  });

  it('requires a Privy access token', async () => {
    expect((await GET(request('GB', '', invitedUser))).status).toBe(401);
    expect(verifyAccessToken).not.toHaveBeenCalled();
  });

  it('denies an invalid Privy access token', async () => {
    verifyAccessToken.mockRejectedValue(new Error('Invalid token'));
    expect((await GET(request('GB'))).status).toBe(401);
  });

  it('allows an invited Privy session in a supported location without wallet proof', async () => {
    const response = await GET(request('GB'));
    expect(response.status).toBe(204);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(verifyAccessToken).toHaveBeenCalledWith('test-token');
  });

  describe('with Supabase pilot invite store configured', () => {
    it('allows an approved Supabase invite even when STOCK_VAULT_ALLOWED_PRIVY_USER_IDS is empty', async () => {
      vi.stubEnv('STOCK_VAULT_ALLOWED_PRIVY_USER_IDS', '');
      verifyAccessToken.mockResolvedValue({ user_id: uninvitedUser });
      const sb = createSupabaseInviteReadMock({
        data: { privy_user_id: uninvitedUser, status: 'approved' },
        error: null,
      });
      supabaseServiceRef.value = sb.client;

      const response = await GET(request('GB'));
      expect(response.status).toBe(204);
      expect(sb.from).toHaveBeenCalledWith('stock_vault_pilot_invites');
      expect(sb.eq).toHaveBeenCalledWith('privy_user_id', uninvitedUser);
    });

    it.each(['revoked', 'rejected'] as const)(
      'makes %s in Supabase stick even if the Privy DID is still in STOCK_VAULT_ALLOWED_PRIVY_USER_IDS',
      async (status) => {
        const sb = createSupabaseInviteReadMock({
          data: { privy_user_id: invitedUser, status },
          error: null,
        });
        supabaseServiceRef.value = sb.client;

        const response = await GET(request('GB'));
        expect(response.status).toBe(403);
        const body = await response.json();
        expect(body.code).toBe('INVITE_DENIED');
        expect(body.inviteStatus).toBe(status);
      }
    );

    it('fails closed (503) on Supabase read errors even if the Privy DID is in STOCK_VAULT_ALLOWED_PRIVY_USER_IDS', async () => {
      const sb = createSupabaseInviteReadMock({
        data: null,
        error: { message: 'connection refused', code: '500' },
      });
      supabaseServiceRef.value = sb.client;

      const response = await GET(request('GB'));
      expect(response.status).toBe(503);
      const body = await response.json();
      expect(body.code).toBe('SERVICE_UNAVAILABLE');
    });

    it('returns PENDING_APPROVAL for requested rows and NOT_INVITED with canRequestAccess=true when no row exists', async () => {
      vi.stubEnv('STOCK_VAULT_ALLOWED_PRIVY_USER_IDS', '');
      verifyAccessToken.mockResolvedValue({ user_id: uninvitedUser });

      supabaseServiceRef.value = createSupabaseInviteReadMock({
        data: { privy_user_id: uninvitedUser, status: 'requested' },
        error: null,
      }).client;
      const pendingRes = await GET(request('GB'));
      expect(pendingRes.status).toBe(403);
      expect(await pendingRes.json()).toMatchObject({
        code: 'PENDING_APPROVAL',
        inviteStatus: 'requested',
      });

      supabaseServiceRef.value = createSupabaseInviteReadMock({
        data: null,
        error: null,
      }).client;
      const missingRes = await GET(request('GB'));
      expect(missingRes.status).toBe(403);
      expect(await missingRes.json()).toMatchObject({
        code: 'NOT_INVITED',
        canRequestAccess: true,
      });
    });

    it('still blocks US locations even for an approved Supabase invite', async () => {
      const sb = createSupabaseInviteReadMock({
        data: { privy_user_id: invitedUser, status: 'approved' },
        error: null,
      });
      supabaseServiceRef.value = sb.client;

      const response = await GET(request('US'));
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'LOCATION_UNAVAILABLE' });
      expect(sb.from).not.toHaveBeenCalled();
    });
  });
});
