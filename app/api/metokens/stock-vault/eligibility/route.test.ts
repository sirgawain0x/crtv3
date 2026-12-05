import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WalletAuthError, requireWalletAuth } from '@/lib/auth/require-wallet';
import { GET } from './route';

vi.mock('@/lib/auth/require-wallet', () => ({
  requireWalletAuth: vi.fn(),
  WalletAuthError: class extends Error {
    constructor(public status: number, message: string) {
      super(message);
    }
  },
}));

const approvedWallet = '0x111111111111111111111111111111111111aAaA';
const unapprovedWallet = '0x2222222222222222222222222222222222222222';
const auth = vi.mocked(requireWalletAuth);

function request(country?: string) {
  return new Request('https://example.test/api/metokens/stock-vault/eligibility', {
    headers: country === undefined ? {} : { 'x-vercel-ip-country': country },
  });
}

describe('Stock Vault eligibility', () => {
  beforeEach(() => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('STOCK_VAULT_ALLOWED_COUNTRIES', 'gb, US, PR');
    vi.stubEnv('STOCK_VAULT_VERIFIED_WALLETS', approvedWallet);
    auth.mockReset().mockResolvedValue({ address: approvedWallet.toLowerCase() });
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each(['STOCK_VAULT_ALLOWED_COUNTRIES', 'STOCK_VAULT_VERIFIED_WALLETS'])(
    'keeps enrollment closed when %s is missing',
    async (name) => {
      vi.stubEnv(name, undefined);
      const response = await GET(request('GB'));
      expect(response.status).toBe(403);
      expect(auth).not.toHaveBeenCalled();
    }
  );

  it.each(['US', 'PR', 'FR', 'GB, US', undefined])('denies location %s', async (country) => {
    const response = await GET(request(country));
    expect(response.status).toBe(403);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(auth).not.toHaveBeenCalled();
  });

  it('denies a country header without trusted Vercel hosting', async () => {
    vi.stubEnv('VERCEL', undefined);
    expect((await GET(request('GB'))).status).toBe(403);
    expect(auth).not.toHaveBeenCalled();
  });

  it('denies a verified signature from an unapproved wallet', async () => {
    auth.mockResolvedValue({ address: unapprovedWallet });
    expect((await GET(request('GB'))).status).toBe(403);
  });

  it('denies an invalid signature', async () => {
    auth.mockRejectedValue(new WalletAuthError(401, 'Invalid signature'));
    expect((await GET(request('GB'))).status).toBe(401);
  });

  it('fails closed if wallet verification is unavailable', async () => {
    auth.mockRejectedValue(new WalletAuthError(503, 'RPC unavailable'));
    expect((await GET(request('GB'))).status).toBe(503);
  });

  it('allows a verified approved wallet in a permitted location', async () => {
    const eligibilityRequest = request('GB');
    const response = await GET(eligibilityRequest);
    expect(response.status).toBe(204);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(auth).toHaveBeenCalledWith(eligibilityRequest);
  });
});
