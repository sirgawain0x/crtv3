import { NextRequest, NextResponse } from 'next/server';
import { isAddress } from 'viem';
import { getEmbeddedWalletAddress, getPrivyUserId } from '@/lib/auth/privy-server-auth';
import { checkBotIdDeep } from '@/lib/middleware/botIdGuard';
import { rateLimiters } from '@/lib/middleware/rateLimit';
import {
  checkStockVaultLocation,
  STOCK_VAULT_PRIVATE_HEADERS,
} from '@/lib/metokens/stock-vault-eligibility';
import {
  isPilotInviteStoreConfigured,
  requestPilotInvite,
} from '@/lib/metokens/stockVaultPilotInviteStore';
import { getPrivyClient } from '@/lib/sdk/privy/client';
import { serverLogger } from '@/lib/utils/logger';

export const dynamic = 'force-dynamic';

/**
 * POST /api/metokens/stock-vault/eligibility/request
 * Records a waitlist request for the verified Privy account in a supported non-US country.
 * Uses an atomic ON CONFLICT DO NOTHING RPC so repeat or concurrent requests never
 * overwrite an admin's approved, rejected, or revoked decision.
 */
export async function POST(request: NextRequest) {
  const verification = await checkBotIdDeep();
  if (verification.isBot) {
    return NextResponse.json(
      { error: 'Access denied' },
      { status: 403, headers: STOCK_VAULT_PRIVATE_HEADERS }
    );
  }

  const rl = await rateLimiters.standard(request);
  if (rl) return rl;

  if (!isPilotInviteStoreConfigured()) {
    return NextResponse.json(
      {
        error: 'Stock Vault waitlist is currently unavailable.',
        code: 'SERVICE_UNAVAILABLE',
      },
      { status: 503, headers: STOCK_VAULT_PRIVATE_HEADERS }
    );
  }

  const location = checkStockVaultLocation(request);
  if (!location.ok) {
    return location.response;
  }

  const userId = await getPrivyUserId(request);
  if (!userId) {
    return NextResponse.json(
      {
        error: 'Sign in with Privy to request Stock Vault pilot access.',
        code: 'AUTH_REQUIRED',
      },
      { status: 401, headers: STOCK_VAULT_PRIVATE_HEADERS }
    );
  }

  let meTokenAddress: string | null = null;
  const rawBody = await request.text().catch(() => '');
  if (rawBody.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return NextResponse.json(
        { error: 'Invalid JSON in request body.' },
        { status: 400, headers: STOCK_VAULT_PRIVATE_HEADERS }
      );
    }
    if (typeof parsed !== 'object' || parsed === null) {
      return NextResponse.json(
        { error: 'Request body must be a JSON object.' },
        { status: 400, headers: STOCK_VAULT_PRIVATE_HEADERS }
      );
    }
    const candidate = (parsed as { meTokenAddress?: unknown }).meTokenAddress;
    if (candidate !== undefined && candidate !== null && candidate !== '') {
      if (typeof candidate !== 'string' || !isAddress(candidate.trim())) {
        return NextResponse.json(
          { error: 'Invalid meTokenAddress.' },
          { status: 400, headers: STOCK_VAULT_PRIVATE_HEADERS }
        );
      }
      meTokenAddress = candidate.trim().toLowerCase();
    }
  }

  let walletAddress: string | null = null;
  try {
    const privyUser = await getPrivyClient().users()._get(userId);
    const embedded = getEmbeddedWalletAddress(privyUser);
    if (embedded && isAddress(embedded)) {
      walletAddress = embedded.toLowerCase();
    }
  } catch {
    // Best-effort wallet resolution; do not fail waitlist submission if Privy lookup blips.
  }

  try {
    const { invite, created } = await requestPilotInvite({
      privyUserId: userId,
      requestedCountry: location.country,
      walletAddress,
      meTokenAddress,
    });

    if (invite.status === 'rejected' || invite.status === 'revoked') {
      return NextResponse.json(
        {
          error: 'This account is not eligible to request Stock Vault pilot access.',
          code: 'INVITE_DENIED',
          inviteStatus: invite.status,
        },
        { status: 403, headers: STOCK_VAULT_PRIVATE_HEADERS }
      );
    }

    if (invite.status === 'approved') {
      return NextResponse.json(
        {
          inviteStatus: 'approved',
          requestedCountry: invite.requested_country,
          created: false,
        },
        { status: 200, headers: STOCK_VAULT_PRIVATE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        inviteStatus: 'requested',
        requestedCountry: invite.requested_country,
        created,
      },
      { status: created ? 201 : 200, headers: STOCK_VAULT_PRIVATE_HEADERS }
    );
  } catch (err) {
    serverLogger.error(
      '[StockVaultEligibilityRequest] Failed to record request:',
      err instanceof Error ? err.message : 'unknown'
    );
    return NextResponse.json(
      {
        error: 'Unable to submit Stock Vault pilot request right now. Please try again.',
        code: 'SERVICE_UNAVAILABLE',
      },
      { status: 503, headers: STOCK_VAULT_PRIVATE_HEADERS }
    );
  }
}
