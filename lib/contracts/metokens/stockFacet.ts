import { type Address } from 'viem';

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

export const BASE_GOOGLC_ADDRESS =
  '0xb2000000000000000000002D0BA3164cc74f58B7' as Address;

export const BASE_AAPLC_ADDRESS =
  '0xb200000000000000000000C2e324d24d7eEcd1fb' as Address;

export const BASE_NVDAC_ADDRESS =
  '0xb20000000000000000000078ee7ce2fE4908108C' as Address;

/** Known Base Mainnet B20 tokenized stock addresses used as fallback for position discovery when the catalog is unavailable/gated. */
export const KNOWN_BASE_B20_STOCKS: readonly Address[] = [
  BASE_GOOGLC_ADDRESS,
  BASE_AAPLC_ADDRESS,
  BASE_NVDAC_ADDRESS,
];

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
