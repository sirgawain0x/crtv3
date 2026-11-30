/**
 * Refresh stored TVL / total_supply for one or more MeTokens from chain.
 *
 * Usage:
 *   npx tsx scripts/sync-metoken-market-data.ts 0xecb6...4846
 *   npx tsx scripts/sync-metoken-market-data.ts --all
 */
import { config } from 'dotenv';
config({ path: '.env.local' });

async function main() {
  const args = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
  const { syncMeTokenMarketData } = await import('../lib/metokens/syncMeTokenMarketData');
  const { createServiceClient } = await import('../lib/sdk/supabase/service');

  let addresses = args;
  if (process.argv.includes('--all')) {
    const supabase = createServiceClient();
    const { data, error } = await supabase.from('metokens').select('address');
    if (error) throw new Error(error.message);
    addresses = (data ?? []).map((row) => String(row.address));
  }

  if (addresses.length === 0) {
    console.error('Pass one or more MeToken addresses, or --all');
    process.exit(1);
  }

  for (const address of addresses) {
    const result = await syncMeTokenMarketData(address);
    console.log(address, result ? JSON.stringify(result) : 'sync failed');
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
