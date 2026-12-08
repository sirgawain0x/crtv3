import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  PlatformAdminAuthError,
  requirePlatformAdmin,
} from '@/lib/access/require-platform-admin';
import { getEmbeddedWalletAddress } from '@/lib/auth/privy-server-auth';
import { checkBotIdDeep } from '@/lib/middleware/botIdGuard';
import { rateLimiters } from '@/lib/middleware/rateLimit';
import { STOCK_VAULT_PRIVATE_HEADERS } from '@/lib/metokens/stock-vault-eligibility';
import {
  isPilotInviteStoreConfigured,
  listPilotInvites,
  PilotInviteConflictError,
  preInvitePilotUserAsAdmin,
  PRIVY_USER_ID_PATTERN,
  updatePilotInviteStatusAsAdmin,
  type StockVaultInviteStatus,
} from '@/lib/metokens/stockVaultPilotInviteStore';
import { getPrivyClient } from '@/lib/sdk/privy/client';
import { serverLogger } from '@/lib/utils/logger';

export const dynamic = 'force-dynamic';

const STATUS_VALUES: readonly StockVaultInviteStatus[] = [
  'requested',
  'approved',
  'rejected',
  'revoked',
];

const preInviteSchema = z.object({
  privy_user_id: z
    .string()
    .trim()
    .regex(PRIVY_USER_ID_PATTERN, 'Invalid Privy DID format (expected did:privy:...)'),
  note: z.string().trim().max(500).optional(),
});

const patchDecisionSchema = z.object({
  privy_user_id: z
    .string()
    .trim()
    .regex(PRIVY_USER_ID_PATTERN, 'Invalid Privy DID format (expected did:privy:...)'),
  status: z.enum(['approved', 'rejected', 'revoked']),
  note: z.string().trim().max(500).optional(),
  confirm_restore: z.boolean().optional(),
});

async function authorizeAdmin(
  request: NextRequest
): Promise<{ ok: true; address: string } | { ok: false; response: NextResponse }> {
  const verification = await checkBotIdDeep();
  if (verification.isBot) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Access denied' },
        { status: 403, headers: STOCK_VAULT_PRIVATE_HEADERS }
      ),
    };
  }

  const rl = await rateLimiters.standard(request);
  if (rl) {
    return { ok: false, response: rl };
  }

  try {
    const { address } = await requirePlatformAdmin(request);
    if (!isPilotInviteStoreConfigured()) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: 'Admin invite management requires server database access' },
          { status: 503, headers: STOCK_VAULT_PRIVATE_HEADERS }
        ),
      };
    }
    return { ok: true, address };
  } catch (error) {
    if (error instanceof PlatformAdminAuthError) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: error.message },
          { status: error.status, headers: STOCK_VAULT_PRIVATE_HEADERS }
        ),
      };
    }
    throw error;
  }
}

function isPrivyNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { status?: unknown; statusCode?: unknown; name?: unknown };
  return (
    record.status === 404 ||
    record.statusCode === 404 ||
    record.name === 'NotFoundError'
  );
}

/**
 * GET /api/metokens/stock-vault/admin/invites
 * Platform-admin only: list waitlist requests and invite decisions.
 */
export async function GET(request: NextRequest) {
  const auth = await authorizeAdmin(request);
  if (!auth.ok) return auth.response;

  const statusParam = request.nextUrl.searchParams.get('status')?.trim();
  let statusFilter: StockVaultInviteStatus | undefined;
  if (statusParam && statusParam !== 'all') {
    if (!STATUS_VALUES.includes(statusParam as StockVaultInviteStatus)) {
      return NextResponse.json(
        { error: 'Invalid status filter' },
        { status: 400, headers: STOCK_VAULT_PRIVATE_HEADERS }
      );
    }
    statusFilter = statusParam as StockVaultInviteStatus;
  }

  try {
    const invites = await listPilotInvites(statusFilter);
    return NextResponse.json({ invites }, { headers: STOCK_VAULT_PRIVATE_HEADERS });
  } catch (err) {
    serverLogger.error(
      '[StockVaultAdminInvites] GET failed:',
      err instanceof Error ? err.message : 'unknown'
    );
    return NextResponse.json(
      { error: 'Failed to load Stock Vault pilot invites' },
      { status: 500, headers: STOCK_VAULT_PRIVATE_HEADERS }
    );
  }
}

/**
 * POST /api/metokens/stock-vault/admin/invites
 * Platform-admin only: verify a Privy DID exists in this app, then pre-invite/approve it.
 */
export async function POST(request: NextRequest) {
  const auth = await authorizeAdmin(request);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Invalid JSON in request body' },
      { status: 400, headers: STOCK_VAULT_PRIVATE_HEADERS }
    );
  }

  const parsed = preInviteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid pre-invite payload' },
      { status: 400, headers: STOCK_VAULT_PRIVATE_HEADERS }
    );
  }

  const { privy_user_id: privyUserId, note } = parsed.data;

  let walletAddress: string | null = null;
  try {
    const privyUser = await getPrivyClient().users()._get(privyUserId);
    if (!privyUser || privyUser.id !== privyUserId) {
      return NextResponse.json(
        {
          error:
            'Privy account not found for this app. Confirm the user has signed in first.',
        },
        { status: 404, headers: STOCK_VAULT_PRIVATE_HEADERS }
      );
    }
    walletAddress = getEmbeddedWalletAddress(privyUser);
  } catch (err) {
    if (isPrivyNotFoundError(err)) {
      return NextResponse.json(
        {
          error:
            'Privy account not found for this app. Confirm the user has signed in first.',
        },
        { status: 404, headers: STOCK_VAULT_PRIVATE_HEADERS }
      );
    }
    serverLogger.error(
      '[StockVaultAdminInvites] Privy user verification failed:',
      err instanceof Error ? err.message : 'unknown'
    );
    return NextResponse.json(
      { error: 'Unable to verify Privy account right now.' },
      { status: 502, headers: STOCK_VAULT_PRIVATE_HEADERS }
    );
  }

  try {
    const invite = await preInvitePilotUserAsAdmin({
      privyUserId,
      walletAddress,
      note: note ?? null,
      reviewedBy: auth.address,
    });
    return NextResponse.json({ invite }, { headers: STOCK_VAULT_PRIVATE_HEADERS });
  } catch (err) {
    if (err instanceof PilotInviteConflictError) {
      return NextResponse.json(
        {
          error: err.message,
          code: 'INVITE_RESTORE_REQUIRED',
          inviteStatus: err.currentStatus,
        },
        { status: 409, headers: STOCK_VAULT_PRIVATE_HEADERS }
      );
    }
    serverLogger.error(
      '[StockVaultAdminInvites] POST failed:',
      err instanceof Error ? err.message : 'unknown'
    );
    return NextResponse.json(
      { error: 'Failed to save Stock Vault pilot pre-invite' },
      { status: 500, headers: STOCK_VAULT_PRIVATE_HEADERS }
    );
  }
}

/**
 * PATCH /api/metokens/stock-vault/admin/invites
 * Platform-admin only: approve, reject, or revoke an existing pilot invite record.
 */
export async function PATCH(request: NextRequest) {
  const auth = await authorizeAdmin(request);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Invalid JSON in request body' },
      { status: 400, headers: STOCK_VAULT_PRIVATE_HEADERS }
    );
  }

  const parsed = patchDecisionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid decision payload' },
      { status: 400, headers: STOCK_VAULT_PRIVATE_HEADERS }
    );
  }

  const {
    privy_user_id: privyUserId,
    status,
    note,
    confirm_restore: confirmRestore,
  } = parsed.data;

  try {
    const invite = await updatePilotInviteStatusAsAdmin({
      privyUserId,
      status,
      ...(note !== undefined ? { note } : {}),
      reviewedBy: auth.address,
      confirmRestore: confirmRestore === true,
    });

    if (!invite) {
      return NextResponse.json(
        { error: 'Pilot invite record not found.' },
        { status: 404, headers: STOCK_VAULT_PRIVATE_HEADERS }
      );
    }

    return NextResponse.json({ invite }, { headers: STOCK_VAULT_PRIVATE_HEADERS });
  } catch (err) {
    if (err instanceof PilotInviteConflictError) {
      return NextResponse.json(
        {
          error: err.message,
          code: 'INVITE_RESTORE_REQUIRED',
          inviteStatus: err.currentStatus,
        },
        { status: 409, headers: STOCK_VAULT_PRIVATE_HEADERS }
      );
    }
    serverLogger.error(
      '[StockVaultAdminInvites] PATCH failed:',
      err instanceof Error ? err.message : 'unknown'
    );
    return NextResponse.json(
      { error: 'Failed to update Stock Vault pilot invite' },
      { status: 500, headers: STOCK_VAULT_PRIVATE_HEADERS }
    );
  }
}
