import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const { verifyAccessToken } = vi.hoisted(() => ({ verifyAccessToken: vi.fn() }));
vi.mock('@/lib/sdk/privy/client', () => ({
  getPrivyClient: () => ({ utils: () => ({ auth: () => ({ verifyAccessToken }) }) }),
}));

const invitedUser = 'did:privy:invited';
const uninvitedUser = 'did:privy:uninvited';

function request(country?: string, token = 'test-token', claimedUser = uninvitedUser) {
  const headers = new Headers({ 'x-privy-user-id': claimedUser });
  if (country !== undefined) headers.set('x-vercel-ip-country', country);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return new Request('https://example.test/api/metokens/stock-vault/eligibility', { headers });
}

describe('Stock Vault eligibility', () => {
  beforeEach(() => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('STOCK_VAULT_ALLOWED_COUNTRIES', 'gb, US, PR');
    vi.stubEnv('STOCK_VAULT_ALLOWED_PRIVY_USER_IDS', ` , ${invitedUser} , `);
    verifyAccessToken.mockReset().mockResolvedValue({ user_id: invitedUser });
  });

  afterEach(() => vi.unstubAllEnvs());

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
});
