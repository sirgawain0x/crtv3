/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useStockVaultEligibility } from './useStockVaultEligibility';

const mocks = vi.hoisted(() => ({
  user: { id: 'did:privy:invited' } as { id: string } | null,
  getAccessToken: vi.fn<() => Promise<string | null>>(),
  fetch: vi.fn<typeof fetch>(),
}));

vi.mock('@privy-io/react-auth', () => ({
  usePrivy: () => ({
    ready: true,
    authenticated: !!mocks.user,
    user: mocks.user,
    getAccessToken: mocks.getAccessToken,
  }),
}));

vi.mock('@/lib/wallet/react', () => ({
  useSmartAccountClient: () => ({ client: null }),
}));

let eligibility: ReturnType<typeof useStockVaultEligibility>;
let root: ReturnType<typeof createRoot>;

function Harness() {
  eligibility = useStockVaultEligibility();
  return null;
}

beforeEach(async () => {
  mocks.user = { id: 'did:privy:invited' };
  mocks.getAccessToken.mockReset().mockResolvedValue('privy-token');
  mocks.fetch.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', mocks.fetch);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Harness />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('checks pilot access with only the Privy bearer token even before a wallet connects', async () => {
  expect(eligibility.canCheck).toBe(true);
  await act(async () => {
    expect(await eligibility.checkEligibility()).toBe(true);
  });
  expect(mocks.fetch).toHaveBeenCalledWith('/api/metokens/stock-vault/eligibility', {
    cache: 'no-store',
    headers: { Authorization: 'Bearer privy-token' },
  });
  expect(eligibility.authHeaders).toEqual({ Authorization: 'Bearer privy-token' });
});

it('discards pending approval when the signed-in Privy account changes', async () => {
  let resolveRequest!: (response: Response) => void;
  mocks.fetch.mockImplementation(() => new Promise((resolve) => { resolveRequest = resolve; }));
  let pending!: Promise<boolean>;
  await act(async () => { pending = eligibility.checkEligibility(); });
  mocks.user = { id: 'did:privy:another' };
  await act(async () => root.render(<Harness />));
  await act(async () => {
    resolveRequest(new Response(null, { status: 204 }));
    expect(await pending).toBe(false);
  });
  expect(eligibility.authHeaders).toBeNull();
});

it('exposes canRequestAccess on NOT_INVITED and submits waitlist request to POST /eligibility/request', async () => {
  mocks.fetch
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: 'This account has not been invited to the Stock Vault pilot.',
          code: 'NOT_INVITED',
          canRequestAccess: true,
        }),
        { status: 403 }
      )
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          inviteStatus: 'requested',
          requestedCountry: 'DE',
          created: true,
        }),
        { status: 201 }
      )
    );

  await act(async () => {
    expect(await eligibility.checkEligibility()).toBe(false);
  });
  expect(eligibility.canRequestAccess).toBe(true);

  await act(async () => {
    expect(await eligibility.requestAccess('0x2222222222222222222222222222222222222222')).toBe(true);
  });
  expect(mocks.fetch).toHaveBeenLastCalledWith('/api/metokens/stock-vault/eligibility/request', {
    method: 'POST',
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer privy-token',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ meTokenAddress: '0x2222222222222222222222222222222222222222' }),
  });
  expect(eligibility.inviteStatus).toBe('requested');
  expect(eligibility.canRequestAccess).toBe(false);
  expect(eligibility.authHeaders).toBeNull();
});
