import {
  encodeAbiParameters,
  encodePacked,
  getAddress,
  type Address,
  type Hex,
} from 'viem';
import { USDC_TOKEN_ADDRESSES } from '@/lib/contracts/USDCToken';
import { USDS_TOKEN_ADDRESSES } from '@/lib/contracts/USDSToken';
import { GHO_TOKEN_ADDRESSES } from '@/lib/contracts/GHOToken';
import { DAI_TOKEN_ADDRESSES } from '@/lib/contracts/DAIToken';

export enum StockStrategyMode {
  NONE = 0,
  RETIREMENT_VAULT = 1,
  DIVIDEND_BUYBACK = 2,
  HYBRID_INDEX = 3,
}

export const STOCK_STRATEGY_LABELS: Record<StockStrategyMode, string> = {
  [StockStrategyMode.NONE]: 'Disabled',
  [StockStrategyMode.RETIREMENT_VAULT]: 'Save Stocks',
  [StockStrategyMode.DIVIDEND_BUYBACK]: 'Dividend Buyback',
  [StockStrategyMode.HYBRID_INDEX]: 'Stock Index',
};

export const BASE_POLICY_REGISTRY =
  '0x8453000000000000000000000000000000000002' as Address;

/** Live Base Mainnet Aerodrome / Dromos Slipstream stock swap adapter (routes all 18 B20/USDC pools at tickSpacing = 10). */
export const BASE_AERODROME_SLIPSTREAM_STOCK_SWAP_ADAPTER =
  '0x864fd96DE2328171130F69f5818cD4a3cb7Db415' as Address;

/** Dromos Slipstream SwapRouter on Base Mainnet used by BASE_AERODROME_SLIPSTREAM_STOCK_SWAP_ADAPTER. */
export const BASE_DROMOS_SLIPSTREAM_SWAP_ROUTER =
  '0x9Ee35Bf1bd69a03c6F0393582030fCe8Bb93D418' as Address;

export const BASE_AERO_B20_USDC_TICK_SPACING = 10;
export const BASE_AERO_GHO_USDC_TICK_SPACING = 1;
export const BASE_AERO_DAI_USDC_TICK_SPACING = 1;
export const BASE_UNIV3_USDS_USDC_POOL_FEE = 500;

// Dividend-paying Base Mainnet B20 stocks (6)
export const BASE_GOOGLC_ADDRESS =
  '0xb2000000000000000000002D0BA3164cc74f58B7' as Address;

export const BASE_NVDAC_ADDRESS =
  '0xb20000000000000000000078ee7ce2fE4908108C' as Address;

export const BASE_METAC_ADDRESS =
  '0xb2000000000000000000008bC8786B856E61707C' as Address;

export const BASE_AAPLC_ADDRESS =
  '0xb200000000000000000000C2e324d24d7eEcd1fb' as Address;

export const BASE_MSFTC_ADDRESS =
  '0xB200000000000000000000Ab99cFa739E253872B' as Address;

export const BASE_ORCLC_ADDRESS =
  '0xb200000000000000000000347AFbA223D7B6b63C' as Address;

// Non-dividend Base Mainnet B20 stocks (12)
export const BASE_AMZNC_ADDRESS =
  '0xb200000000000000000000d9192b6B456483C2E8' as Address;

export const BASE_SPCXC_ADDRESS =
  '0xb2000000000000000000007b9fcbd005511aCBd5' as Address;

export const BASE_TSLAC_ADDRESS =
  '0xb2000000000000000000001e800a7f5189430cD0' as Address;

export const BASE_MSTRC_ADDRESS =
  '0xb2000000000000000000004884b426556b92883d' as Address;

export const BASE_ANTC_ADDRESS =
  '0xb20000000000000000000016e38FD364d271Ba28' as Address;

export const BASE_SNDKC_ADDRESS =
  '0xb200000000000000000000397293Cb8cda9a10c5' as Address;

export const BASE_CRCLC_ADDRESS =
  '0xB20000000000000000000019f6E7C675b73C2e4D' as Address;

export const BASE_INTCC_ADDRESS =
  '0xB2000000000000000000004AFF16039bA04bdFBc' as Address;

export const BASE_AMDC_ADDRESS =
  '0xB2000000000000000000000d8Ce462E99ee7A47B' as Address;

export const BASE_PLTRC_ADDRESS =
  '0xb2000000000000000000007d16372840dF4dAbbe' as Address;

export const BASE_NFLXC_ADDRESS =
  '0xb20000000000000000000058B8c947e44011dFE6' as Address;

export const BASE_NOWC_ADDRESS =
  '0xB20000000000000000000082Cd2C7801305808Df' as Address;

/** All 18 Base Mainnet B20 tokenized stock addresses (6 dividend-paying + 12 non-dividend) used as fallback for position discovery when the catalog is unavailable/gated. */
export const KNOWN_BASE_B20_STOCKS: readonly Address[] = [
  // Dividend-paying (6)
  BASE_GOOGLC_ADDRESS,
  BASE_NVDAC_ADDRESS,
  BASE_METAC_ADDRESS,
  BASE_AAPLC_ADDRESS,
  BASE_MSFTC_ADDRESS,
  BASE_ORCLC_ADDRESS,
  // Non-dividend (12)
  BASE_AMZNC_ADDRESS,
  BASE_SPCXC_ADDRESS,
  BASE_TSLAC_ADDRESS,
  BASE_MSTRC_ADDRESS,
  BASE_ANTC_ADDRESS,
  BASE_SNDKC_ADDRESS,
  BASE_CRCLC_ADDRESS,
  BASE_INTCC_ADDRESS,
  BASE_AMDC_ADDRESS,
  BASE_PLTRC_ADDRESS,
  BASE_NFLXC_ADDRESS,
  BASE_NOWC_ADDRESS,
];

export type StockSwapDirection = 'buy' | 'sell';

/**
 * Encodes single-hop `swapData` (32 bytes: `abi.encode(int24(tickSpacing))`)
 * for `AerodromeSlipstreamStockSwapAdapter` (`USDC <-> Stock`).
 */
export function encodeAeroSingleHopSwapData(
  tickSpacing: number = BASE_AERO_B20_USDC_TICK_SPACING
): Hex {
  if (!Number.isInteger(tickSpacing) || tickSpacing <= 0) {
    throw new Error('Aerodrome Slipstream tickSpacing must be a positive integer');
  }
  return encodeAbiParameters([{ type: 'int24' }], [tickSpacing]);
}

/**
 * Encodes 2-hop packed Slipstream `swapData` (66 bytes) for `AerodromeSlipstreamStockSwapAdapter`:
 * - buy  (`GHO -> USDC -> Stock`): `GHO (20B) | int24(1) (3B) | USDC (20B) | int24(10) (3B) | Stock (20B)`
 * - sell (`Stock -> USDC -> GHO`): `Stock (20B) | int24(10) (3B) | USDC (20B) | int24(1) (3B) | GHO (20B)`
 */
export function encodeAeroGhoStockSwapData(
  stock: Address,
  direction: StockSwapDirection,
  options?: {
    ghoAddress?: Address;
    usdcAddress?: Address;
    ghoUsdcTickSpacing?: number;
    usdcStockTickSpacing?: number;
  }
): Hex {
  const gho = getAddress(options?.ghoAddress ?? GHO_TOKEN_ADDRESSES.base);
  const usdc = getAddress(options?.usdcAddress ?? USDC_TOKEN_ADDRESSES.base);
  const stockAddr = getAddress(stock);
  const ghoTick = options?.ghoUsdcTickSpacing ?? BASE_AERO_GHO_USDC_TICK_SPACING;
  const stockTick = options?.usdcStockTickSpacing ?? BASE_AERO_B20_USDC_TICK_SPACING;

  if (!Number.isInteger(ghoTick) || ghoTick <= 0 || !Number.isInteger(stockTick) || stockTick <= 0) {
    throw new Error('Aerodrome Slipstream tickSpacing must be a positive integer');
  }

  return direction === 'buy'
    ? encodePacked(
        ['address', 'int24', 'address', 'int24', 'address'],
        [gho, ghoTick, usdc, stockTick, stockAddr]
      )
    : encodePacked(
        ['address', 'int24', 'address', 'int24', 'address'],
        [stockAddr, stockTick, usdc, ghoTick, gho]
      );
}

/**
 * Encodes 2-hop packed Slipstream `swapData` (66 bytes) for `AerodromeSlipstreamStockSwapAdapter`
 * using legacy Base DAI (Hub 1, `0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb`, DAI/USDC tickSpacing = 1):
 * - buy  (`DAI -> USDC -> Stock`): `DAI (20B) | int24(1) (3B) | USDC (20B) | int24(10) (3B) | Stock (20B)`
 * - sell (`Stock -> USDC -> DAI`): `Stock (20B) | int24(10) (3B) | USDC (20B) | int24(1) (3B) | DAI (20B)`
 */
export function encodeAeroDaiStockSwapData(
  stock: Address,
  direction: StockSwapDirection,
  options?: {
    daiAddress?: Address;
    usdcAddress?: Address;
    daiUsdcTickSpacing?: number;
    usdcStockTickSpacing?: number;
  }
): Hex {
  const dai = getAddress(options?.daiAddress ?? DAI_TOKEN_ADDRESSES.base);
  const usdc = getAddress(options?.usdcAddress ?? USDC_TOKEN_ADDRESSES.base);
  const stockAddr = getAddress(stock);
  const daiTick = options?.daiUsdcTickSpacing ?? BASE_AERO_DAI_USDC_TICK_SPACING;
  const stockTick = options?.usdcStockTickSpacing ?? BASE_AERO_B20_USDC_TICK_SPACING;

  if (!Number.isInteger(daiTick) || daiTick <= 0 || !Number.isInteger(stockTick) || stockTick <= 0) {
    throw new Error('Aerodrome Slipstream tickSpacing must be a positive integer');
  }

  return direction === 'buy'
    ? encodePacked(
        ['address', 'int24', 'address', 'int24', 'address'],
        [dai, daiTick, usdc, stockTick, stockAddr]
      )
    : encodePacked(
        ['address', 'int24', 'address', 'int24', 'address'],
        [stockAddr, stockTick, usdc, daiTick, dai]
      );
}

/**
 * Encodes 2-hop packed V3 `swapData` (66 bytes) for `UniswapV3StockSwapAdapter`:
 * - buy  (`USDS -> USDC -> Stock`): `USDS (20B) | uint24(500) (3B) | USDC (20B) | uint24(poolFee) (3B) | Stock (20B)`
 * - sell (`Stock -> USDC -> USDS`): `Stock (20B) | uint24(poolFee) (3B) | USDC (20B) | uint24(500) (3B) | USDS (20B)`
 */
export function encodeUniV3UsdsStockSwapData(
  stock: Address,
  direction: StockSwapDirection,
  poolFee: number,
  options?: {
    usdsAddress?: Address;
    usdcAddress?: Address;
    usdsUsdcPoolFee?: number;
  }
): Hex {
  const usds = getAddress(options?.usdsAddress ?? USDS_TOKEN_ADDRESSES.base);
  const usdc = getAddress(options?.usdcAddress ?? USDC_TOKEN_ADDRESSES.base);
  const stockAddr = getAddress(stock);
  const stableFee = options?.usdsUsdcPoolFee ?? BASE_UNIV3_USDS_USDC_POOL_FEE;

  if (!Number.isInteger(poolFee) || poolFee <= 0 || !Number.isInteger(stableFee) || stableFee <= 0) {
    throw new Error('Uniswap V3 poolFee must be a positive integer');
  }

  return direction === 'buy'
    ? encodePacked(
        ['address', 'uint24', 'address', 'uint24', 'address'],
        [usds, stableFee, usdc, poolFee, stockAddr]
      )
    : encodePacked(
        ['address', 'uint24', 'address', 'uint24', 'address'],
        [stockAddr, poolFee, usdc, stableFee, usds]
      );
}

/**
 * On-chain events emitted by StockFacet & StockIndexFacet whenever a MeToken configures
 * a basket or acquires a stock. Querying these logs by indexed `meToken` reconstructs a
 * per-vault historical stock inventory without relying on the gated Coinbase catalog or
 * live Chainlink price feeds.
 */
export const STOCK_INVENTORY_EVENTS_ABI = [
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: 'address', name: 'meToken', type: 'address' },
      { indexed: true, internalType: 'address', name: 'assetIn', type: 'address' },
      { indexed: true, internalType: 'address', name: 'stockOut', type: 'address' },
      { indexed: false, internalType: 'address', name: 'adapter', type: 'address' },
      { indexed: false, internalType: 'uint256', name: 'amountIn', type: 'uint256' },
      { indexed: false, internalType: 'uint256', name: 'stockReceived', type: 'uint256' },
      { indexed: false, internalType: 'uint256', name: 'multiplierAtExecution', type: 'uint256' },
    ],
    name: 'StockConverted',
    type: 'event',
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: 'address', name: 'meToken', type: 'address' },
      { indexed: true, internalType: 'bool', name: 'isBuy', type: 'bool' },
      { indexed: true, internalType: 'address', name: 'stock', type: 'address' },
      { indexed: false, internalType: 'address', name: 'hubAsset', type: 'address' },
      { indexed: false, internalType: 'address', name: 'adapter', type: 'address' },
      { indexed: false, internalType: 'uint256', name: 'amountIn', type: 'uint256' },
      { indexed: false, internalType: 'uint256', name: 'amountOut', type: 'uint256' },
    ],
    name: 'HybridIndexRebalanced',
    type: 'event',
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: 'address', name: 'meToken', type: 'address' },
      { indexed: true, internalType: 'address', name: 'owner', type: 'address' },
      { indexed: false, internalType: 'uint8', name: 'mode', type: 'uint8' },
      { indexed: false, internalType: 'uint16', name: 'feeToStockBps', type: 'uint16' },
      { indexed: false, internalType: 'uint16', name: 'maxSlippageBps', type: 'uint16' },
      { indexed: false, internalType: 'bool', name: 'allowKeeperExecution', type: 'bool' },
      { indexed: false, internalType: 'address', name: 'beneficiary', type: 'address' },
      { indexed: false, internalType: 'address[]', name: 'basketStocks', type: 'address[]' },
      { indexed: false, internalType: 'uint16[]', name: 'basketWeightsBps', type: 'uint16[]' },
    ],
    name: 'StockStrategyConfigured',
    type: 'event',
  },
] as const;

/** Selector for StockFacet.configureStockStrategy — used with DiamondLoupe to detect if StockFacet is live. */
export const CONFIGURE_STOCK_STRATEGY_SELECTOR = '0x005d14ed' as const;

/** Selector for StockDividendFacet.harvestDividends — used with DiamondLoupe to detect if Phase 2 is live. */
export const HARVEST_DIVIDENDS_SELECTOR = '0x153f48f8' as const;

/** Selector for StockIndexFacet.configureHybridIndex — used with DiamondLoupe to detect if Phase 3 is live. */
export const CONFIGURE_HYBRID_INDEX_SELECTOR = '0x32f718e4' as const;

export const DIAMOND_LOUPE_FACET_ADDRESS_ABI = [
  {
    inputs: [{ internalType: 'bytes4', name: '_functionSelector', type: 'bytes4' }],
    name: 'facetAddress',
    outputs: [{ internalType: 'address', name: 'facetAddress_', type: 'address' }],
    stateMutability: 'view',
    type: 'function',
  },
] as const;

export const METOKEN_HUB_READ_ABI = [
  {
    inputs: [{ internalType: 'address', name: 'meToken', type: 'address' }],
    name: 'getMeTokenInfo',
    outputs: [
      {
        components: [
          { internalType: 'address', name: 'owner', type: 'address' },
          { internalType: 'uint256', name: 'hubId', type: 'uint256' },
          { internalType: 'uint256', name: 'balancePooled', type: 'uint256' },
          { internalType: 'uint256', name: 'balanceLocked', type: 'uint256' },
          { internalType: 'uint256', name: 'startTime', type: 'uint256' },
          { internalType: 'uint256', name: 'endTime', type: 'uint256' },
          { internalType: 'uint256', name: 'targetHubId', type: 'uint256' },
          { internalType: 'address', name: 'migration', type: 'address' },
        ],
        internalType: 'struct MeTokenInfo',
        name: '',
        type: 'tuple',
      },
    ],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [{ internalType: 'uint256', name: 'hubId', type: 'uint256' }],
    name: 'getHubInfo',
    outputs: [
      {
        components: [
          { internalType: 'uint256', name: 'startTime', type: 'uint256' },
          { internalType: 'uint256', name: 'endTime', type: 'uint256' },
          { internalType: 'uint256', name: 'endCooldown', type: 'uint256' },
          { internalType: 'uint256', name: 'refundRatio', type: 'uint256' },
          { internalType: 'uint256', name: 'targetRefundRatio', type: 'uint256' },
          { internalType: 'address', name: 'owner', type: 'address' },
          { internalType: 'address', name: 'vault', type: 'address' },
          { internalType: 'address', name: 'asset', type: 'address' },
          { internalType: 'bool', name: 'updating', type: 'bool' },
          { internalType: 'bool', name: 'reconfigure', type: 'bool' },
          { internalType: 'bool', name: 'active', type: 'bool' },
        ],
        internalType: 'struct HubInfo',
        name: '',
        type: 'tuple',
      },
    ],
    stateMutability: 'view',
    type: 'function',
  },
] as const;

export const STOCK_FACET_ABI = [
  {
    inputs: [{ internalType: 'address', name: 'stock', type: 'address' }],
    name: 'getStockAssetConfig',
    outputs: [
      {
        components: [
          { internalType: 'bool', name: 'active', type: 'bool' },
          { internalType: 'uint8', name: 'decimals', type: 'uint8' },
          { internalType: 'address', name: 'priceFeed', type: 'address' },
        ],
        internalType: 'struct IStockFacet.StockAssetConfig',
        name: '',
        type: 'tuple',
      },
    ],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [{ internalType: 'address', name: 'asset', type: 'address' }],
    name: 'getStableAssetConfig',
    outputs: [
      {
        components: [
          { internalType: 'bool', name: 'active', type: 'bool' },
          { internalType: 'uint8', name: 'decimals', type: 'uint8' },
          { internalType: 'address', name: 'priceFeed', type: 'address' },
        ],
        internalType: 'struct IStockFacet.StableAssetConfig',
        name: '',
        type: 'tuple',
      },
    ],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'isStockPaused',
    outputs: [{ internalType: 'bool', name: '', type: 'bool' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'getMaxFeeToStockBps',
    outputs: [{ internalType: 'uint16', name: '', type: 'uint16' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [{ internalType: 'address', name: 'meToken', type: 'address' }],
    name: 'getMeTokenStockConfig',
    outputs: [
      {
        components: [
          { internalType: 'bool', name: 'enabled', type: 'bool' },
          { internalType: 'bool', name: 'allowKeeperExecution', type: 'bool' },
          { internalType: 'uint8', name: 'mode', type: 'uint8' },
          { internalType: 'uint16', name: 'feeToStockBps', type: 'uint16' },
          { internalType: 'uint16', name: 'maxSlippageBps', type: 'uint16' },
          { internalType: 'uint16', name: 'targetStockBps', type: 'uint16' },
          { internalType: 'address', name: 'beneficiary', type: 'address' },
          { internalType: 'address[]', name: 'basketStocks', type: 'address[]' },
          { internalType: 'uint16[]', name: 'basketWeightsBps', type: 'uint16[]' },
        ],
        internalType: 'struct IStockFacet.MeTokenStockConfigView',
        name: 'viewCfg',
        type: 'tuple',
      },
    ],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [
      { internalType: 'address', name: 'meToken', type: 'address' },
      { internalType: 'address', name: 'asset', type: 'address' },
    ],
    name: 'getPendingStockFees',
    outputs: [{ internalType: 'uint256', name: '', type: 'uint256' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [
      { internalType: 'address', name: 'meToken', type: 'address' },
      { internalType: 'address', name: 'stock', type: 'address' },
    ],
    name: 'getCreatorStockPosition',
    outputs: [
      {
        components: [
          { internalType: 'uint256', name: 'rawBalance', type: 'uint256' },
          { internalType: 'uint256', name: 'scaledBalance', type: 'uint256' },
          { internalType: 'uint256', name: 'currentMultiplier', type: 'uint256' },
          { internalType: 'uint256', name: 'principalScaledBalance', type: 'uint256' },
          { internalType: 'address', name: 'costBasisAsset', type: 'address' },
          { internalType: 'uint256', name: 'costBasis', type: 'uint256' },
          { internalType: 'uint256', name: 'multiplierDeltaRaw', type: 'uint256' },
        ],
        internalType: 'struct IStockFacet.StockPositionView',
        name: 'pos',
        type: 'tuple',
      },
    ],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [
      { internalType: 'address', name: 'meToken', type: 'address' },
      { internalType: 'uint8', name: 'mode', type: 'uint8' },
      { internalType: 'uint16', name: 'feeToStockBps', type: 'uint16' },
      { internalType: 'uint16', name: 'maxSlippageBps', type: 'uint16' },
      { internalType: 'bool', name: 'allowKeeperExecution', type: 'bool' },
      { internalType: 'address', name: 'beneficiary', type: 'address' },
      { internalType: 'address[]', name: 'basketStocks', type: 'address[]' },
      { internalType: 'uint16[]', name: 'basketWeightsBps', type: 'uint16[]' },
    ],
    name: 'configureStockStrategy',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [{ internalType: 'address', name: 'meToken', type: 'address' }],
    name: 'disableStockStrategy',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [
      { internalType: 'address', name: 'meToken', type: 'address' },
      { internalType: 'address', name: 'asset', type: 'address' },
      { internalType: 'uint256', name: 'amount', type: 'uint256' },
    ],
    name: 'fundStockVault',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [
      { internalType: 'address', name: 'meToken', type: 'address' },
      { internalType: 'address', name: 'stock', type: 'address' },
      { internalType: 'uint256', name: 'rawAmount', type: 'uint256' },
      { internalType: 'address', name: 'recipient', type: 'address' },
    ],
    name: 'withdrawStock',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [
      { internalType: 'address', name: 'meToken', type: 'address' },
      { internalType: 'address', name: 'asset', type: 'address' },
      { internalType: 'uint256', name: 'amount', type: 'uint256' },
      { internalType: 'address', name: 'recipient', type: 'address' },
    ],
    name: 'withdrawPendingStockFees',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
] as const;

export const STOCK_DIVIDEND_FACET_ABI = [
  {
    inputs: [{ internalType: 'address', name: 'stock', type: 'address' }],
    name: 'getStockCorporateAction',
    outputs: [
      {
        components: [
          { internalType: 'uint256', name: 'splitFactorWad', type: 'uint256' },
          { internalType: 'uint256', name: 'maxVerifiedMultiplier', type: 'uint256' },
          { internalType: 'uint64', name: 'verifiedAt', type: 'uint64' },
        ],
        internalType: 'struct IStockDividendFacet.StockCorporateAction',
        name: '',
        type: 'tuple',
      },
    ],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [
      { internalType: 'address', name: 'meToken', type: 'address' },
      { internalType: 'address', name: 'stock', type: 'address' },
    ],
    name: 'getDividendPosition',
    outputs: [
      {
        components: [
          { internalType: 'bool', name: 'corporateActionVerified', type: 'bool' },
          { internalType: 'bool', name: 'baselineInitialized', type: 'bool' },
          { internalType: 'uint256', name: 'splitFactorWad', type: 'uint256' },
          { internalType: 'uint256', name: 'maxVerifiedMultiplier', type: 'uint256' },
          { internalType: 'uint256', name: 'currentDividendMultiplier', type: 'uint256' },
          { internalType: 'uint256', name: 'principalDividendScaledBalance', type: 'uint256' },
          { internalType: 'uint256', name: 'harvestableDividendRaw', type: 'uint256' },
          { internalType: 'uint256', name: 'cumulativeDonated', type: 'uint256' },
        ],
        internalType: 'struct IStockDividendFacet.DividendPositionView',
        name: 'divPos',
        type: 'tuple',
      },
    ],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [
      { internalType: 'address', name: 'meToken', type: 'address' },
      { internalType: 'address', name: 'asset', type: 'address' },
    ],
    name: 'getCumulativeDividendDonations',
    outputs: [{ internalType: 'uint256', name: '', type: 'uint256' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [
      { internalType: 'address', name: 'meToken', type: 'address' },
      { internalType: 'address', name: 'stock', type: 'address' },
    ],
    name: 'syncDividendPrincipalBaseline',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
] as const;

export const STOCK_INDEX_FACET_ABI = [
  {
    inputs: [
      {
        components: [
          { internalType: 'address', name: 'meToken', type: 'address' },
          { internalType: 'uint16', name: 'feeToStockBps', type: 'uint16' },
          { internalType: 'uint16', name: 'maxSlippageBps', type: 'uint16' },
          { internalType: 'uint16', name: 'targetStockBps', type: 'uint16' },
          { internalType: 'uint16', name: 'driftThresholdBps', type: 'uint16' },
          { internalType: 'uint32', name: 'rebalanceCooldown', type: 'uint32' },
          { internalType: 'bool', name: 'allowKeeperExecution', type: 'bool' },
          { internalType: 'address', name: 'beneficiary', type: 'address' },
          { internalType: 'address[]', name: 'basketStocks', type: 'address[]' },
          { internalType: 'uint16[]', name: 'basketWeightsBps', type: 'uint16[]' },
        ],
        internalType: 'struct IStockIndexFacet.HybridIndexConfigParams',
        name: 'params',
        type: 'tuple',
      },
    ],
    name: 'configureHybridIndex',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [{ internalType: 'address', name: 'meToken', type: 'address' }],
    name: 'getHybridIndexConfig',
    outputs: [
      {
        components: [
          { internalType: 'uint16', name: 'targetStockBps', type: 'uint16' },
          { internalType: 'uint16', name: 'driftThresholdBps', type: 'uint16' },
          { internalType: 'uint32', name: 'rebalanceCooldown', type: 'uint32' },
          { internalType: 'uint64', name: 'lastRebalanceAt', type: 'uint64' },
          { internalType: 'bool', name: 'trackedStocksSynced', type: 'bool' },
        ],
        internalType: 'struct IStockIndexFacet.HybridIndexConfigView',
        name: 'cfgView',
        type: 'tuple',
      },
    ],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [{ internalType: 'address', name: 'meToken', type: 'address' }],
    name: 'getHybridIndexSnapshot',
    outputs: [
      {
        components: [
          { internalType: 'address', name: 'hubAsset', type: 'address' },
          { internalType: 'uint256', name: 'totalVaultUsdWad', type: 'uint256' },
          { internalType: 'uint256', name: 'stableCashUsdWad', type: 'uint256' },
          { internalType: 'uint256', name: 'totalStocksUsdWad', type: 'uint256' },
          { internalType: 'uint16', name: 'targetStockBps', type: 'uint16' },
          { internalType: 'uint16', name: 'actualStockBps', type: 'uint16' },
          { internalType: 'address[]', name: 'stocks', type: 'address[]' },
          { internalType: 'uint16[]', name: 'targetWeightsBps', type: 'uint16[]' },
          { internalType: 'uint16[]', name: 'actualWeightsBps', type: 'uint16[]' },
          { internalType: 'uint256[]', name: 'stockUsdValuesWad', type: 'uint256[]' },
          { internalType: 'int256[]', name: 'driftBps', type: 'int256[]' },
          { internalType: 'bool', name: 'needsRebalance', type: 'bool' },
        ],
        internalType: 'struct IStockIndexFacet.HybridIndexSnapshotView',
        name: 'snap',
        type: 'tuple',
      },
    ],
    stateMutability: 'view',
    type: 'function',
  },
] as const;
