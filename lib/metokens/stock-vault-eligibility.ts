import 'server-only';

import { getPrivyUserId } from '@/lib/auth/privy-server-auth';
import {
  getPilotInvite,
  isPilotInviteStoreConfigured,
  type StockVaultInviteStatus,
} from '@/lib/metokens/stockVaultPilotInviteStore';
import { serverLogger } from '@/lib/utils/logger';

export const STOCK_VAULT_PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' };

const US_AND_TERRITORIES = new Set(['US', 'AS', 'GU', 'MP', 'PR', 'UM', 'VI']);

export type StockVaultDenialCode =
  | 'ENROLLMENT_CLOSED'
  | 'LOCATION_UNAVAILABLE'
  | 'AUTH_REQUIRED'
  | 'PENDING_APPROVAL'
  | 'INVITE_DENIED'
  | 'NOT_INVITED'
  | 'SERVICE_UNAVAILABLE';

export function configuredValues(value: string | undefined): string[] {
  return value?.split(',').map((entry) => entry.trim()).filter(Boolean) ?? [];
}

function denied(
  error: string,
  status: number,
  extra?: {
    code?: StockVaultDenialCode;
    inviteStatus?: StockVaultInviteStatus;
    canRequestAccess?: boolean;
  }
): Response {
  return Response.json(
    { error, ...extra },
    { status, headers: STOCK_VAULT_PRIVATE_HEADERS }
  );
}

/**
 * Enforce edge location rules for new Stock Vault exposure (Reg S non-US gate).
 * Note: This controls Creative TV app/API exposure only; the Base Diamond
 * authorizes vault actions by MeToken ownership, and withdrawals/recovery remain ungated.
 */
export function checkStockVaultLocation(
  request: Request
): { ok: true; country: string } | { ok: false; response: Response } {
  const countries = configuredValues(process.env.STOCK_VAULT_ALLOWED_COUNTRIES)
    .map((country) => country.toUpperCase());

  if (!countries.length) {
    return {
      ok: false,
      response: denied('Stock Vault enrollment is currently closed.', 403, {
        code: 'ENROLLMENT_CLOSED',
      }),
    };
  }

  const country = request.headers.get('x-vercel-ip-country')?.trim().toUpperCase();
  if (
    process.env.VERCEL !== '1' ||
    !country ||
    !/^[A-Z]{2}$/.test(country) ||
    US_AND_TERRITORIES.has(country) ||
    !countries.includes(country)
  ) {
    return {
      ok: false,
      response: denied('Stock Vault enrollment is unavailable in your location.', 403, {
        code: 'LOCATION_UNAVAILABLE',
      }),
    };
  }

  return { ok: true, country };
}

/**
 * Authorize pilot access using edge location, verified Privy session, and authoritative
 * Supabase invite status (falling back to env allowlist only when Supabase is unconfigured
 * or when no explicit decision exists in Supabase).
 *
 * Explicit DB rejections/revocations and DB read failures fail closed even if the Privy ID
 * is present in STOCK_VAULT_ALLOWED_PRIVY_USER_IDS.
 */
export async function checkStockVaultEligibility(request: Request): Promise<Response | null> {
  const countries = configuredValues(process.env.STOCK_VAULT_ALLOWED_COUNTRIES)
    .map((country) => country.toUpperCase());
  const allowedUsers = configuredValues(process.env.STOCK_VAULT_ALLOWED_PRIVY_USER_IDS);
  const storeConfigured = isPilotInviteStoreConfigured();

  if (!countries.length || (!allowedUsers.length && !storeConfigured)) {
    return denied('Stock Vault enrollment is currently closed.', 403, {
      code: 'ENROLLMENT_CLOSED',
    });
  }

  const location = checkStockVaultLocation(request);
  if (!location.ok) {
    return location.response;
  }

  const userId = await getPrivyUserId(request);
  if (!userId) {
    return denied('Sign in with Privy to check Stock Vault eligibility.', 401, {
      code: 'AUTH_REQUIRED',
    });
  }

  if (storeConfigured) {
    let invite;
    try {
      invite = await getPilotInvite(userId);
    } catch (err) {
      serverLogger.error(
        '[StockVaultEligibility] Failing closed on Supabase invite read error:',
        err instanceof Error ? err.message : 'unknown'
      );
      return denied(
        'Unable to verify Stock Vault pilot access right now. Please try again.',
        503,
        { code: 'SERVICE_UNAVAILABLE' }
      );
    }

    if (invite) {
      if (invite.status === 'rejected' || invite.status === 'revoked') {
        return denied('This account is not eligible for the Stock Vault pilot.', 403, {
          code: 'INVITE_DENIED',
          inviteStatus: invite.status,
        });
      }
      if (invite.status === 'approved') {
        return null;
      }
      if (invite.status === 'requested') {
        if (allowedUsers.includes(userId)) {
          return null;
        }
        return denied('Your Stock Vault pilot access request is pending review.', 403, {
          code: 'PENDING_APPROVAL',
          inviteStatus: 'requested',
        });
      }
    }

    if (allowedUsers.includes(userId)) {
      return null;
    }

    return denied('This account has not been invited to the Stock Vault pilot.', 403, {
      code: 'NOT_INVITED',
      canRequestAccess: true,
    });
  }

  if (!allowedUsers.includes(userId)) {
    return denied('This account has not been invited to the Stock Vault pilot.', 403, {
      code: 'NOT_INVITED',
      canRequestAccess: false,
    });
  }

  return null;
}
