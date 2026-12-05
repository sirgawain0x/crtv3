import 'server-only';

import { getPrivyUserId } from '@/lib/auth/privy-server-auth';

export const STOCK_VAULT_PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' };

const US_AND_TERRITORIES = new Set(['US', 'AS', 'GU', 'MP', 'PR', 'UM', 'VI']);

function configuredValues(value: string | undefined): string[] {
  return value?.split(',').map((entry) => entry.trim()).filter(Boolean) ?? [];
}

function denied(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: STOCK_VAULT_PRIVATE_HEADERS });
}

/** Authorize pilot access using edge location and the signed-in Privy account. */
export async function checkStockVaultEligibility(request: Request): Promise<Response | null> {
  const countries = configuredValues(process.env.STOCK_VAULT_ALLOWED_COUNTRIES)
    .map((country) => country.toUpperCase());
  const allowedUsers = configuredValues(process.env.STOCK_VAULT_ALLOWED_PRIVY_USER_IDS);

  if (!countries.length || !allowedUsers.length) {
    return denied('Stock Vault enrollment is currently closed.', 403);
  }

  const country = request.headers.get('x-vercel-ip-country')?.trim().toUpperCase();
  if (
    process.env.VERCEL !== '1' ||
    !country ||
    !/^[A-Z]{2}$/.test(country) ||
    US_AND_TERRITORIES.has(country) ||
    !countries.includes(country)
  ) {
    return denied('Stock Vault enrollment is unavailable in your location.', 403);
  }

  const userId = await getPrivyUserId(request);
  if (!userId) return denied('Sign in with Privy to check Stock Vault eligibility.', 401);
  if (!allowedUsers.includes(userId)) {
    return denied('This account has not been invited to the Stock Vault pilot.', 403);
  }
  return null;
}
