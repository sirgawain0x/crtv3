import 'server-only';

import { requireWalletAuth, WalletAuthError } from '@/lib/auth/require-wallet';

export const STOCK_VAULT_PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' };

const US_AND_TERRITORIES = new Set(['US', 'AS', 'GU', 'MP', 'PR', 'UM', 'VI']);

function configuredValues(value: string | undefined): string[] {
  return value?.split(',').map((entry) => entry.trim()).filter(Boolean) ?? [];
}

function denied(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: STOCK_VAULT_PRIVATE_HEADERS });
}

/** Authorize app access using edge location and an independently reviewed wallet. */
export async function checkStockVaultEligibility(request: Request): Promise<Response | null> {
  const countries = configuredValues(process.env.STOCK_VAULT_ALLOWED_COUNTRIES)
    .map((country) => country.toUpperCase());
  const verifiedWallets = configuredValues(process.env.STOCK_VAULT_VERIFIED_WALLETS)
    .map((address) => address.toLowerCase());

  if (!countries.length || !verifiedWallets.length) {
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

  try {
    const { address } = await requireWalletAuth(request);
    if (!verifiedWallets.includes(address.toLowerCase())) {
      return denied('This wallet has not been approved for Stock Vault enrollment.', 403);
    }
    return null;
  } catch (error) {
    const status = error instanceof WalletAuthError ? error.status : 503;
    if (status === 503) {
      return denied('Wallet verification is temporarily unavailable.', status);
    }
    return denied('Verify ownership of your wallet to check Stock Vault eligibility.', status);
  }
}
