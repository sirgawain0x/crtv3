import {
  checkStockVaultEligibility,
  STOCK_VAULT_PRIVATE_HEADERS,
} from '@/lib/metokens/stock-vault-eligibility';

export async function GET(request: Request) {
  const denial = await checkStockVaultEligibility(request);
  return denial ?? new Response(null, { status: 204, headers: STOCK_VAULT_PRIVATE_HEADERS });
}
