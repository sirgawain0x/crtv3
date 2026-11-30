/**
 * Manual backfill for metoken_transactions from on-chain Mint/Burn logs.
 *
 * Usage:
 *   npx tsx scripts/backfill-metoken-trades.ts              # default lookback
 *   npx tsx scripts/backfill-metoken-trades.ts --lookback 200000
 *   npx tsx scripts/backfill-metoken-trades.ts --from 60000000 --dry-run
 */
import { config } from 'dotenv';
config({ path: '.env.local' });

async function main() {
  const args = process.argv.slice(2);
  const flag = (name: string) => args.includes(`--${name}`);
  const value = (name: string) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 ? args[index + 1] : undefined;
  };

  const { indexMeTokenTrades } = await import('../lib/metokens/tradeIndexer');

  const result = await indexMeTokenTrades({
    lookbackBlocks: value('lookback') ? Number(value('lookback')) : undefined,
    fromBlock: value('from') ? Number(value('from')) : undefined,
    dryRun: flag('dry-run'),
  });

  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
