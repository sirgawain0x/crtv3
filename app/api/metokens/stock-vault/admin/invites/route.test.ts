import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET, PATCH, POST } from './route';

const {
  requirePlatformAdminMock,
  getPrivyUserMock,
  supabaseServiceRef,
} = vi.hoisted(() => ({
  requirePlatformAdminMock: vi.fn(),
  getPrivyUserMock: vi.fn(),
  supabaseServiceRef: { value: null as unknown },
}));

vi.mock('@/lib/middleware/botIdGuard', () => ({
  checkBotIdDeep: vi.fn(async () => ({ isBot: false })),
}));

vi.mock('@/lib/middleware/rateLimit', () => ({
  rateLimiters: { standard: vi.fn(async () => null) },
}));

vi.mock('@/lib/access/require-platform-admin', () => ({
  requirePlatformAdmin: requirePlatformAdminMock,
  PlatformAdminAuthError: class PlatformAdminAuthError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
}));

vi.mock('@/lib/sdk/privy/client', () => ({
  getPrivyClient: () => ({
    users: () => ({ _get: getPrivyUserMock }),
  }),
}));

vi.mock('@/lib/sdk/supabase/service', () => ({
  get supabaseService() {
    return supabaseServiceRef.value;
  },
}));

import { PlatformAdminAuthError } from '@/lib/access/require-platform-admin';

const ADMIN_ADDR = '0x1Fde40a4046Eda0cA0539Dd6c77ABF8933B94260';
const VALID_DID = 'did:privy:cmqs5tgfd00a20ck1xy2mfhcp';
const EMBEDDED_WALLET = '0x3333333333333333333333333333333333333333';

describe('/api/metokens/stock-vault/admin/invites', () => {
  beforeEach(() => {
    requirePlatformAdminMock.mockReset().mockResolvedValue({ address: ADMIN_ADDR });
    getPrivyUserMock.mockReset().mockResolvedValue({
      id: VALID_DID,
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
  });

  afterEach(() => {
    supabaseServiceRef.value = null;
  });

  it('rejects non-admin callers on GET/POST/PATCH', async () => {
    requirePlatformAdminMock.mockRejectedValue(
      new PlatformAdminAuthError(403, 'Platform admin wallet required')
    );

    expect(
      (await GET(new NextRequest('https://example.test/api/metokens/stock-vault/admin/invites'))).status
    ).toBe(403);
    expect(
      (
        await POST(
          new NextRequest('https://example.test/api/metokens/stock-vault/admin/invites', {
            method: 'POST',
            body: JSON.stringify({ privy_user_id: VALID_DID }),
          })
        )
      ).status
    ).toBe(403);
    expect(
      (
        await PATCH(
          new NextRequest('https://example.test/api/metokens/stock-vault/admin/invites', {
            method: 'PATCH',
            body: JSON.stringify({ privy_user_id: VALID_DID, status: 'approved' }),
          })
        )
      ).status
    ).toBe(403);
  });

  it('lists invites with optional status filter', async () => {
    const eqMock = vi.fn().mockResolvedValue({
      data: [{ privy_user_id: VALID_DID, status: 'requested' }],
      error: null,
    });
    const limitMock = vi.fn(() => ({ eq: eqMock }));
    const orderMock = vi.fn(() => ({ limit: limitMock }));
    const selectMock = vi.fn(() => ({ order: orderMock }));
    supabaseServiceRef.value = { from: vi.fn(() => ({ select: selectMock })) };

    const res = await GET(
      new NextRequest('https://example.test/api/metokens/stock-vault/admin/invites?status=requested')
    );
    expect(res.status).toBe(200);
    expect(eqMock).toHaveBeenCalledWith('status', 'requested');
    expect(await res.json()).toEqual({
      invites: [{ privy_user_id: VALID_DID, status: 'requested' }],
    });
  });

  it('POST verifies the Privy DID exists in this app before pre-inviting', async () => {
    const singleMock = vi.fn().mockResolvedValue({
      data: {
        privy_user_id: VALID_DID,
        status: 'approved',
        wallet_address: EMBEDDED_WALLET.toLowerCase(),
        reviewed_by: ADMIN_ADDR.toLowerCase(),
      },
      error: null,
    });
    const selectMock = vi.fn(() => ({ single: singleMock }));
    const upsertMock = vi.fn(() => ({ select: selectMock }));
    supabaseServiceRef.value = { from: vi.fn(() => ({ upsert: upsertMock })) };

    // Unknown Privy user -> 404
    getPrivyUserMock.mockRejectedValueOnce(Object.assign(new Error('Not found'), { status: 404 }));
    const notFoundRes = await POST(
      new NextRequest('https://example.test/api/metokens/stock-vault/admin/invites', {
        method: 'POST',
        body: JSON.stringify({ privy_user_id: VALID_DID }),
      })
    );
    expect(notFoundRes.status).toBe(404);
    expect(upsertMock).not.toHaveBeenCalled();

    // Verified Privy user -> 200 and records reviewed_by
    const okRes = await POST(
      new NextRequest('https://example.test/api/metokens/stock-vault/admin/invites', {
        method: 'POST',
        body: JSON.stringify({ privy_user_id: VALID_DID, note: 'Creator pilot' }),
      })
    );
    expect(okRes.status).toBe(200);
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        privy_user_id: VALID_DID,
        status: 'approved',
        wallet_address: EMBEDDED_WALLET.toLowerCase(),
        note: 'Creator pilot',
        reviewed_by: ADMIN_ADDR.toLowerCase(),
      }),
      { onConflict: 'privy_user_id' }
    );
  });

  it('PATCH updates decision status (approved/rejected/revoked) with reviewer audit fields', async () => {
    const maybeSingleMock = vi.fn().mockResolvedValue({
      data: {
        privy_user_id: VALID_DID,
        status: 'revoked',
        reviewed_by: ADMIN_ADDR.toLowerCase(),
      },
      error: null,
    });
    const selectMock = vi.fn(() => ({ maybeSingle: maybeSingleMock }));
    const eqMock = vi.fn(() => ({ select: selectMock }));
    const updateMock = vi.fn(() => ({ eq: eqMock }));
    supabaseServiceRef.value = { from: vi.fn(() => ({ update: updateMock })) };

    const res = await PATCH(
      new NextRequest('https://example.test/api/metokens/stock-vault/admin/invites', {
        method: 'PATCH',
        body: JSON.stringify({
          privy_user_id: VALID_DID,
          status: 'revoked',
          note: 'Residency changed',
        }),
      })
    );
    expect(res.status).toBe(200);
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'revoked',
        note: 'Residency changed',
        reviewed_by: ADMIN_ADDR.toLowerCase(),
      })
    );
    expect(eqMock).toHaveBeenCalledWith('privy_user_id', VALID_DID);
  });
});
