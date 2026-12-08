'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { encodeFunctionData, zeroAddress, type Address } from 'viem';
import { publicClient } from '@/lib/viem';
import { useSmartAccountClient } from '@/lib/wallet/react';
import { useGasSponsorship } from '@/lib/hooks/wallet/useGasSponsorship';
import { useToast } from '@/components/ui/use-toast';
import { appendBuilderCode } from '@/lib/utils/builder-code';
import { logger } from '@/lib/utils/logger';
import {
  METOKEN_DIAMOND_BASE,
  METOKENS_BASE_ASSETS,
} from '@/lib/contracts/metokens/deployments';
import {
  CONFIGURE_HYBRID_INDEX_SELECTOR,
  CONFIGURE_STOCK_STRATEGY_SELECTOR,
  DIAMOND_LOUPE_FACET_ADDRESS_ABI,
  HARVEST_DIVIDENDS_SELECTOR,
  KNOWN_BASE_B20_STOCKS,
  METOKEN_HUB_READ_ABI,
  STOCK_DIVIDEND_FACET_ABI,
  STOCK_FACET_ABI,
  STOCK_INDEX_FACET_ABI,
  StockStrategyMode,
} from '@/lib/contracts/metokens/stockFacet';
import {
  fetchVaultStockInventory,
  getCachedVaultStockInventory,
} from '@/lib/metokens/stockVaultInventory';
import { runB20WithdrawalPreflight } from '@/lib/metokens/b20Preflight';

const ERC20_METADATA_ABI = [
  {
    inputs: [
      { internalType: 'address', name: 'spender', type: 'address' },
      { internalType: 'uint256', name: 'amount', type: 'uint256' },
    ],
    name: 'approve',
    outputs: [{ internalType: 'bool', name: '', type: 'bool' }],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [],
    name: 'symbol',
    outputs: [{ internalType: 'string', name: '', type: 'string' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'decimals',
    outputs: [{ internalType: 'uint8', name: '', type: 'uint8' }],
    stateMutability: 'view',
    type: 'function',
  },
] as const;

export interface AssetMetadata {
  address: Address;
  symbol: string;
  decimals: number;
}

const KNOWN_BASE_ASSETS: Record<string, { symbol: string; decimals: number }> = {
  [METOKENS_BASE_ASSETS.DAI.toLowerCase()]: { symbol: 'DAI', decimals: 18 },
  [METOKENS_BASE_ASSETS.USDC.toLowerCase()]: { symbol: 'USDC', decimals: 6 },
  [METOKENS_BASE_ASSETS.USDS.toLowerCase()]: { symbol: 'USDS', decimals: 18 },
  [METOKENS_BASE_ASSETS.GHO.toLowerCase()]: { symbol: 'GHO', decimals: 18 },
};

async function resolveAssetMetadata(address: Address): Promise<AssetMetadata> {
  const known = KNOWN_BASE_ASSETS[address.toLowerCase()];
  if (known) {
    return { address, ...known };
  }
  try {
    const [symbol, decimals] = await Promise.all([
      publicClient.readContract({
        address,
        abi: ERC20_METADATA_ABI,
        functionName: 'symbol',
      }),
      publicClient.readContract({
        address,
        abi: ERC20_METADATA_ABI,
        functionName: 'decimals',
      }),
    ]);
    return { address, symbol, decimals: Number(decimals) };
  } catch {
    return {
      address,
      symbol: `${address.slice(0, 6)}...${address.slice(-4)}`,
      decimals: 18,
    };
  }
}

export interface MeTokenStockConfigState {
  enabled: boolean;
  allowKeeperExecution: boolean;
  mode: StockStrategyMode;
  feeToStockBps: number;
  maxSlippageBps: number;
  targetStockBps: number;
  beneficiary: Address;
  basketStocks: Address[];
  basketWeightsBps: number[];
}

export interface PendingFeeBalance {
  asset: Address;
  symbol: string;
  decimals: number;
  amount: bigint;
  isCurrentHub: boolean;
}

export interface StockPositionState {
  stock: Address;
  stockDecimals?: number;
  inActiveBasket: boolean;
  isApproved: boolean;
  rawBalance: bigint;
  scaledBalance: bigint;
  currentMultiplier: bigint;
  principalScaledBalance: bigint;
  costBasisAsset: Address;
  costBasisSymbol: string;
  costBasisDecimals: number;
  costBasis: bigint;
  multiplierDeltaRaw: bigint;
}

export interface DividendPositionState {
  corporateActionVerified: boolean;
  baselineInitialized: boolean;
  splitFactorWad: bigint;
  maxVerifiedMultiplier: bigint;
  currentDividendMultiplier: bigint;
  principalDividendScaledBalance: bigint;
  harvestableDividendRaw: bigint;
  cumulativeDonated: bigint;
}

export interface ConfigureStockStrategyInput {
  mode: StockStrategyMode;
  feeToStockBps: number;
  maxSlippageBps: number;
  allowKeeperExecution: boolean;
  beneficiary: Address;
  basketStocks: Address[];
  basketWeightsBps: number[];
}

export interface ConfigureHybridIndexInput {
  feeToStockBps: number;
  maxSlippageBps: number;
  targetStockBps: number;
  driftThresholdBps: number;
  rebalanceCooldown: number;
  allowKeeperExecution: boolean;
  beneficiary: Address;
  basketStocks: Address[];
  basketWeightsBps: number[];
}

export interface HybridIndexConfigState {
  targetStockBps: number;
  driftThresholdBps: number;
  rebalanceCooldown: number;
  lastRebalanceAt: bigint;
  trackedStocksSynced: boolean;
}

export interface HybridIndexSnapshotState {
  hubAsset: Address;
  totalVaultUsdWad: bigint;
  stableCashUsdWad: bigint;
  totalStocksUsdWad: bigint;
  targetStockBps: number;
  actualStockBps: number;
  stocks: Address[];
  targetWeightsBps: number[];
  actualWeightsBps: number[];
  stockUsdValuesWad: bigint[];
  driftBps: bigint[];
  needsRebalance: boolean;
}

export function useMeTokenStockVault(
  meTokenAddress: Address | undefined,
  catalogAddresses: Address[],
  authorizeExposure: (wallet: Address) => Promise<boolean>
) {
  const { client } = useSmartAccountClient({});
  const { getGasContext } = useGasSponsorship();
  const { toast } = useToast();

  const [isFacetInstalled, setIsFacetInstalled] = useState<boolean>(false);
  const [isPhase2Installed, setIsPhase2Installed] = useState<boolean>(false);
  const [isPhase3Installed, setIsPhase3Installed] = useState<boolean>(false);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [maxFeeToStockBps, setMaxFeeToStockBps] = useState<number>(0);
  const [meTokenOwner, setMeTokenOwner] = useState<Address | null>(null);
  const [hubAsset, setHubAsset] = useState<AssetMetadata | null>(null);
  const [isHubAssetApprovedForKeeper, setIsHubAssetApprovedForKeeper] =
    useState<boolean>(false);
  const [config, setConfig] = useState<MeTokenStockConfigState | null>(null);
  const [pendingFees, setPendingFees] = useState<bigint>(BigInt(0));
  const [pendingFeeBalances, setPendingFeeBalances] = useState<
    PendingFeeBalance[]
  >([]);
  const [approvedStockSet, setApprovedStockSet] = useState<Set<string>>(new Set());
  const [positions, setPositions] = useState<StockPositionState[]>([]);
  const [dividendPositionsByStock, setDividendPositionsByStock] = useState<
    Record<string, DividendPositionState>
  >({});
  const [cumulativeDividendDonated, setCumulativeDividendDonated] =
    useState<bigint>(BigInt(0));
  const [hybridIndexConfig, setHybridIndexConfig] =
    useState<HybridIndexConfigState | null>(null);
  const [hybridIndexSnapshot, setHybridIndexSnapshot] =
    useState<HybridIndexSnapshotState | null>(null);
  const [inventoryHistoryLoading, setInventoryHistoryLoading] =
    useState<boolean>(false);
  const [inventoryHistoryIncomplete, setInventoryHistoryIncomplete] =
    useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const submittingRef = useRef<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const scanRequestRef = useRef<number>(0);
  const activeMeTokenRef = useRef<Address | undefined>(meTokenAddress);
  activeMeTokenRef.current = meTokenAddress;

  // Invalidate any in-flight refresh and clear vault-specific payout/holding state immediately
  // whenever the active MeToken changes so a previous vault's beneficiary can never bleed over.
  useEffect(() => {
    scanRequestRef.current += 1;
    setMeTokenOwner(null);
    setHubAsset(null);
    setIsHubAssetApprovedForKeeper(false);
    setConfig(null);
    setHybridIndexConfig(null);
    setHybridIndexSnapshot(null);
    setPendingFees(BigInt(0));
    setPendingFeeBalances([]);
    setPositions([]);
    setDividendPositionsByStock({});
    setCumulativeDividendDonated(BigInt(0));
    setInventoryHistoryLoading(false);
    setInventoryHistoryIncomplete(false);
  }, [meTokenAddress]);

  // Stable key so refetch does not thrash when catalog array identity changes
  const catalogKey = useMemo(
    () =>
      catalogAddresses
        .map((a) => a.toLowerCase())
        .sort()
        .join(','),
    [catalogAddresses]
  );

  const refetch = useCallback(async () => {
    if (!meTokenAddress) {
      if (!activeMeTokenRef.current) {
        setLoading(false);
      }
      return;
    }

    // Reject stale callbacks captured for a previous MeToken before mutating requestId or loading state
    if (
      activeMeTokenRef.current?.toLowerCase() !== meTokenAddress.toLowerCase()
    ) {
      return;
    }

    const requestId = ++scanRequestRef.current;

    const isStale = () =>
      scanRequestRef.current !== requestId ||
      activeMeTokenRef.current?.toLowerCase() !== meTokenAddress.toLowerCase();

    setLoading(true);
    setError(null);
    try {
      // 1. Resolve the meToken's live owner and hub connector asset onchain (DAI / USDC / USDS / GHO)
      let resolvedHubAsset: AssetMetadata | null = null;
      let resolvedMeTokenOwner: Address | null = null;
      try {
        const meTokenInfo = await publicClient.readContract({
          address: METOKEN_DIAMOND_BASE,
          abi: METOKEN_HUB_READ_ABI,
          functionName: 'getMeTokenInfo',
          args: [meTokenAddress],
        });
        if (isStale()) return;
        if (meTokenInfo.owner && meTokenInfo.owner !== zeroAddress) {
          resolvedMeTokenOwner = meTokenInfo.owner;
        }
        if (meTokenInfo.hubId > BigInt(0)) {
          const hubInfo = await publicClient.readContract({
            address: METOKEN_DIAMOND_BASE,
            abi: METOKEN_HUB_READ_ABI,
            functionName: 'getHubInfo',
            args: [meTokenInfo.hubId],
          });
          if (isStale()) return;
          if (hubInfo.asset && hubInfo.asset !== zeroAddress) {
            resolvedHubAsset = await resolveAssetMetadata(hubInfo.asset);
            if (isStale()) return;
          }
        }
      } catch (hubErr) {
        if (isStale()) return;
        logger.warn('Could not read onchain hub asset for meToken:', hubErr);
      }
      if (isStale()) return;
      setMeTokenOwner(resolvedMeTokenOwner);
      setHubAsset(resolvedHubAsset);

      // 2. Check via DiamondLoupe whether StockFacet (Phase 1), StockDividendFacet (Phase 2), and StockIndexFacet (Phase 3) are live
      const [facetAddr, phase2FacetAddr, phase3FacetAddr] = await Promise.all([
        publicClient.readContract({
          address: METOKEN_DIAMOND_BASE,
          abi: DIAMOND_LOUPE_FACET_ADDRESS_ABI,
          functionName: 'facetAddress',
          args: [CONFIGURE_STOCK_STRATEGY_SELECTOR],
        }),
        publicClient.readContract({
          address: METOKEN_DIAMOND_BASE,
          abi: DIAMOND_LOUPE_FACET_ADDRESS_ABI,
          functionName: 'facetAddress',
          args: [HARVEST_DIVIDENDS_SELECTOR],
        }),
        publicClient.readContract({
          address: METOKEN_DIAMOND_BASE,
          abi: DIAMOND_LOUPE_FACET_ADDRESS_ABI,
          functionName: 'facetAddress',
          args: [CONFIGURE_HYBRID_INDEX_SELECTOR],
        }),
      ]);
      if (isStale()) return;

      if (!facetAddr || facetAddr.toLowerCase() === zeroAddress) {
        setIsFacetInstalled(false);
        setIsPhase2Installed(false);
        setIsPhase3Installed(false);
        setIsHubAssetApprovedForKeeper(false);
        setConfig(null);
        setPositions([]);
        setDividendPositionsByStock({});
        setCumulativeDividendDonated(BigInt(0));
        setHybridIndexConfig(null);
        setHybridIndexSnapshot(null);
        setApprovedStockSet(new Set());
        setPendingFees(BigInt(0));
        setPendingFeeBalances([]);
        setLoading(false);
        return;
      }

      const phase2Live = Boolean(
        phase2FacetAddr && phase2FacetAddr.toLowerCase() !== zeroAddress
      );
      const phase3Live = Boolean(
        phase3FacetAddr && phase3FacetAddr.toLowerCase() !== zeroAddress
      );
      setIsFacetInstalled(true);
      setIsPhase2Installed(phase2Live);
      setIsPhase3Installed(phase3Live);

      // 3. Read global state & creator strategy config
      const [paused, maxFeeBps, rawCfg] = await Promise.all([
        publicClient.readContract({
          address: METOKEN_DIAMOND_BASE,
          abi: STOCK_FACET_ABI,
          functionName: 'isStockPaused',
        }),
        publicClient.readContract({
          address: METOKEN_DIAMOND_BASE,
          abi: STOCK_FACET_ABI,
          functionName: 'getMaxFeeToStockBps',
        }),
        publicClient.readContract({
          address: METOKEN_DIAMOND_BASE,
          abi: STOCK_FACET_ABI,
          functionName: 'getMeTokenStockConfig',
          args: [meTokenAddress],
        }),
      ]);
      if (isStale()) return;

      setIsPaused(Boolean(paused));
      setMaxFeeToStockBps(Number(maxFeeBps));

      const parsedConfig: MeTokenStockConfigState = {
        enabled: rawCfg.enabled,
        allowKeeperExecution: rawCfg.allowKeeperExecution,
        mode: rawCfg.mode as StockStrategyMode,
        feeToStockBps: Number(rawCfg.feeToStockBps),
        maxSlippageBps: Number(rawCfg.maxSlippageBps),
        targetStockBps: Number(rawCfg.targetStockBps),
        beneficiary: rawCfg.beneficiary,
        basketStocks: [...rawCfg.basketStocks],
        basketWeightsBps: rawCfg.basketWeightsBps.map((w) => Number(w)),
      };
      setConfig(parsedConfig);

      // 3b. Phase 3: read Hybrid Index config & live Chainlink valuation snapshot
      let snapshotStocks: Address[] = [];
      if (phase3Live) {
        try {
          const [rawIdxCfg, rawIdxSnap] = await Promise.all([
            publicClient.readContract({
              address: METOKEN_DIAMOND_BASE,
              abi: STOCK_INDEX_FACET_ABI,
              functionName: 'getHybridIndexConfig',
              args: [meTokenAddress],
            }),
            parsedConfig.mode === StockStrategyMode.HYBRID_INDEX
              ? publicClient
                  .readContract({
                    address: METOKEN_DIAMOND_BASE,
                    abi: STOCK_INDEX_FACET_ABI,
                    functionName: 'getHybridIndexSnapshot',
                    args: [meTokenAddress],
                  })
                  .catch(() => null)
              : Promise.resolve(null),
          ]);
          if (isStale()) return;
          setHybridIndexConfig({
            targetStockBps: Number(rawIdxCfg.targetStockBps),
            driftThresholdBps: Number(rawIdxCfg.driftThresholdBps),
            rebalanceCooldown: Number(rawIdxCfg.rebalanceCooldown),
            lastRebalanceAt: rawIdxCfg.lastRebalanceAt,
            trackedStocksSynced: rawIdxCfg.trackedStocksSynced,
          });
          if (rawIdxSnap) {
            snapshotStocks = [...rawIdxSnap.stocks];
          }
          setHybridIndexSnapshot(
            rawIdxSnap
              ? {
                  hubAsset: rawIdxSnap.hubAsset,
                  totalVaultUsdWad: rawIdxSnap.totalVaultUsdWad,
                  stableCashUsdWad: rawIdxSnap.stableCashUsdWad,
                  totalStocksUsdWad: rawIdxSnap.totalStocksUsdWad,
                  targetStockBps: Number(rawIdxSnap.targetStockBps),
                  actualStockBps: Number(rawIdxSnap.actualStockBps),
                  stocks: [...rawIdxSnap.stocks],
                  targetWeightsBps: rawIdxSnap.targetWeightsBps.map((w) =>
                    Number(w)
                  ),
                  actualWeightsBps: rawIdxSnap.actualWeightsBps.map((w) =>
                    Number(w)
                  ),
                  stockUsdValuesWad: [...rawIdxSnap.stockUsdValuesWad],
                  driftBps: [...rawIdxSnap.driftBps],
                  needsRebalance: Boolean(rawIdxSnap.needsRebalance),
                }
              : null
          );
        } catch (idxErr) {
          if (isStale()) return;
          logger.warn('Could not read Phase 3 Hybrid Index state:', idxErr);
          setHybridIndexConfig(null);
          setHybridIndexSnapshot(null);
        }
      } else {
        setHybridIndexConfig(null);
        setHybridIndexSnapshot(null);
      }

      // 4. Check keeper settlement-asset approval & read pending fees across ALL Base hub assets
      if (resolvedHubAsset) {
        try {
          const stableCfg = await publicClient.readContract({
            address: METOKEN_DIAMOND_BASE,
            abi: STOCK_FACET_ABI,
            functionName: 'getStableAssetConfig',
            args: [resolvedHubAsset.address],
          });
          if (isStale()) return;
          setIsHubAssetApprovedForKeeper(Boolean(stableCfg.active));
        } catch {
          if (isStale()) return;
          setIsHubAssetApprovedForKeeper(false);
        }
      } else {
        setIsHubAssetApprovedForKeeper(false);
      }

      const feeAssetMap = new Map<string, Address>();
      for (const knownAddr of Object.values(METOKENS_BASE_ASSETS)) {
        feeAssetMap.set(knownAddr.toLowerCase(), knownAddr as Address);
      }
      if (resolvedHubAsset) {
        feeAssetMap.set(
          resolvedHubAsset.address.toLowerCase(),
          resolvedHubAsset.address
        );
      }
      const feeAssets = Array.from(feeAssetMap.values());
      const feeResults = await publicClient.multicall({
        contracts: feeAssets.map((asset) => ({
          address: METOKEN_DIAMOND_BASE,
          abi: STOCK_FACET_ABI,
          functionName: 'getPendingStockFees' as const,
          args: [meTokenAddress, asset] as const,
        })),
        allowFailure: true,
      });

      const feeBalances: PendingFeeBalance[] = [];
      let currentHubPending = BigInt(0);
      await Promise.all(
        feeResults.map(async (res, idx) => {
          if (res.status !== 'success') return;
          const asset = feeAssets[idx];
          const isCurrentHub = Boolean(
            resolvedHubAsset &&
              asset.toLowerCase() === resolvedHubAsset.address.toLowerCase()
          );
          if (isCurrentHub) {
            currentHubPending = res.result;
          }
          if (isCurrentHub || res.result > BigInt(0)) {
            const meta =
              isCurrentHub && resolvedHubAsset
                ? resolvedHubAsset
                : await resolveAssetMetadata(asset);
            feeBalances.push({
              asset,
              symbol: meta.symbol,
              decimals: meta.decimals,
              amount: res.result,
              isCurrentHub,
            });
          }
        })
      );
      feeBalances.sort((a, b) => Number(b.isCurrentHub) - Number(a.isCurrentHub));
      if (isStale()) return;
      setPendingFees(currentHubPending);
      setPendingFeeBalances(feeBalances);

      // 5. Build union of basketStocks + Phase 3 tracked snapshot stocks + already-cached
      //    per-vault inventory + catalog tokens + known Base B20 fallback addresses so vault
      //    loading & default-wallet recovery finish immediately without waiting on eth_getLogs.
      const cachedInventoryStocks = getCachedVaultStockInventory(meTokenAddress);

      const candidateMap = new Map<string, Address>();
      const basketSet = new Set<string>();
      for (const s of parsedConfig.basketStocks) {
        const key = s.toLowerCase();
        candidateMap.set(key, s);
        basketSet.add(key);
      }
      for (const s of snapshotStocks) {
        const key = s.toLowerCase();
        if (!candidateMap.has(key)) {
          candidateMap.set(key, s);
        }
      }
      for (const s of cachedInventoryStocks) {
        const key = s.toLowerCase();
        if (!candidateMap.has(key)) {
          candidateMap.set(key, s);
        }
      }
      if (catalogKey) {
        for (const addr of catalogKey.split(',')) {
          if (addr && !candidateMap.has(addr)) {
            candidateMap.set(addr, addr as Address);
          }
        }
      }
      for (const s of KNOWN_BASE_B20_STOCKS) {
        const key = s.toLowerCase();
        if (!candidateMap.has(key)) {
          candidateMap.set(key, s);
        }
      }
      const candidates = Array.from(candidateMap.values());

      // Kick off bounded background history scan with its own loading state so it never blocks
      // vault loading or default-wallet recovery. Both foreground and background paths publish
      // through `publishPositions` for this `requestId` so either completion order preserves
      // discovered holdings while still dropping positions that have closed.
      let fgPositions: StockPositionState[] = [];
      let bgPositions: StockPositionState[] = [];
      const publishPositions = () => {
        if (isStale()) return;
        const byStock = new Map<string, StockPositionState>();
        for (const p of fgPositions) {
          byStock.set(p.stock.toLowerCase(), p);
        }
        for (const p of bgPositions) {
          byStock.set(p.stock.toLowerCase(), p);
        }
        setPositions(Array.from(byStock.values()));
      };

      setInventoryHistoryLoading(true);
      void fetchVaultStockInventory(meTokenAddress)
        .then(async (inventoryScan) => {
          if (isStale()) return;
          setInventoryHistoryIncomplete(inventoryScan.historyIncomplete);

          const newlyDiscovered = inventoryScan.stocks.filter(
            (s) => !candidateMap.has(s.toLowerCase())
          );
          if (newlyDiscovered.length === 0) return;

          const [extraApprovals, extraPositions] = await Promise.all([
            publicClient
              .multicall({
                contracts: newlyDiscovered.map((stock) => ({
                  address: METOKEN_DIAMOND_BASE,
                  abi: STOCK_FACET_ABI,
                  functionName: 'getStockAssetConfig' as const,
                  args: [stock] as const,
                })),
                allowFailure: true,
              })
              .catch(() => []),
            publicClient
              .multicall({
                contracts: newlyDiscovered.map((stock) => ({
                  address: METOKEN_DIAMOND_BASE,
                  abi: STOCK_FACET_ABI,
                  functionName: 'getCreatorStockPosition' as const,
                  args: [meTokenAddress, stock] as const,
                })),
                allowFailure: true,
              })
              .catch(() => []),
          ]);

          if (isStale()) return;

          const extraEnriched: StockPositionState[] = [];
          for (let i = 0; i < newlyDiscovered.length; i++) {
            const posRes = extraPositions[i];
            if (!posRes || posRes.status !== 'success') continue;
            if (posRes.result.rawBalance <= BigInt(0)) continue;
            const stock = newlyDiscovered[i];
            const appRes = extraApprovals[i];
            const isApproved =
              appRes && appRes.status === 'success'
                ? Boolean(appRes.result.active)
                : false;
            const stockDecimals =
              appRes &&
              appRes.status === 'success' &&
              Number(appRes.result.decimals) > 0
                ? Number(appRes.result.decimals)
                : 8;
            const basisAddr =
              posRes.result.costBasisAsset &&
              posRes.result.costBasisAsset !== zeroAddress
                ? posRes.result.costBasisAsset
                : resolvedHubAsset?.address ?? zeroAddress;
            const basisMeta =
              basisAddr !== zeroAddress
                ? await resolveAssetMetadata(basisAddr)
                : null;
            if (isStale()) return;

            extraEnriched.push({
              stock,
              stockDecimals,
              inActiveBasket: basketSet.has(stock.toLowerCase()),
              isApproved,
              rawBalance: posRes.result.rawBalance,
              scaledBalance: posRes.result.scaledBalance,
              currentMultiplier: posRes.result.currentMultiplier,
              principalScaledBalance: posRes.result.principalScaledBalance,
              costBasisAsset: basisAddr,
              costBasisSymbol: basisMeta?.symbol ?? 'ASSET',
              costBasisDecimals: basisMeta?.decimals ?? 18,
              costBasis: posRes.result.costBasis,
              multiplierDeltaRaw: posRes.result.multiplierDeltaRaw,
            });
          }

          if (extraEnriched.length > 0 && !isStale()) {
            bgPositions = extraEnriched;
            publishPositions();
          }
        })
        .catch(() => {
          if (!isStale()) {
            setInventoryHistoryIncomplete(true);
          }
        })
        .finally(() => {
          if (!isStale()) {
            setInventoryHistoryLoading(false);
          }
        });

      if (candidates.length > 0) {
        // Batch-check onchain approval via getStockAssetConfig
        const approvalCalls = candidates.map((stock) => ({
          address: METOKEN_DIAMOND_BASE,
          abi: STOCK_FACET_ABI,
          functionName: 'getStockAssetConfig' as const,
          args: [stock] as const,
        }));
        const approvalResults = await publicClient.multicall({
          contracts: approvalCalls,
          allowFailure: true,
        });
        if (isStale()) return;

        const nextApproved = new Set<string>();
        const stockDecimalsMap = new Map<string, number>();
        approvalResults.forEach((res, idx) => {
          if (res.status !== 'success') return;
          const stockKey = candidates[idx].toLowerCase();
          if (res.result.active) {
            nextApproved.add(stockKey);
          }
          const dec = Number(res.result.decimals);
          if (dec > 0) {
            stockDecimalsMap.set(stockKey, dec);
          }
        });
        setApprovedStockSet(nextApproved);

        // Discover positions across ALL candidates (including delisted stocks) so removed/delisted holdings remain withdrawable!
        const posCalls = candidates.map((stock) => ({
          address: METOKEN_DIAMOND_BASE,
          abi: STOCK_FACET_ABI,
          functionName: 'getCreatorStockPosition' as const,
          args: [meTokenAddress, stock] as const,
        }));
        const posResults = await publicClient.multicall({
          contracts: posCalls,
          allowFailure: true,
        });

        const rawPositions: Array<{
          stock: Address;
          inActiveBasket: boolean;
          isApproved: boolean;
          pos: {
            rawBalance: bigint;
            scaledBalance: bigint;
            currentMultiplier: bigint;
            principalScaledBalance: bigint;
            costBasisAsset: Address;
            costBasis: bigint;
            multiplierDeltaRaw: bigint;
          };
        }> = [];

        posResults.forEach((res, idx) => {
          if (res.status !== 'success') return;
          const stock = candidates[idx];
          const key = stock.toLowerCase();
          const inActiveBasket = basketSet.has(key);
          const isApproved = nextApproved.has(key);
          if (inActiveBasket || res.result.rawBalance > BigInt(0)) {
            rawPositions.push({
              stock,
              inActiveBasket,
              isApproved,
              pos: res.result,
            });
          }
        });

        // Resolve symbol & decimals for each position's own costBasisAsset
        const basisAssetMetaCache = new Map<string, AssetMetadata>();
        const enriched: StockPositionState[] = await Promise.all(
          rawPositions.map(async ({ stock, inActiveBasket, isApproved, pos }) => {
            const basisAddr =
              pos.costBasisAsset && pos.costBasisAsset !== zeroAddress
                ? pos.costBasisAsset
                : resolvedHubAsset?.address ?? zeroAddress;
            const basisKey = basisAddr.toLowerCase();
            let meta = basisAssetMetaCache.get(basisKey);
            if (!meta && basisAddr !== zeroAddress) {
              meta = await resolveAssetMetadata(basisAddr);
              basisAssetMetaCache.set(basisKey, meta);
            }
            return {
              stock,
              stockDecimals: stockDecimalsMap.get(stock.toLowerCase()) ?? 8,
              inActiveBasket,
              isApproved,
              rawBalance: pos.rawBalance,
              scaledBalance: pos.scaledBalance,
              currentMultiplier: pos.currentMultiplier,
              principalScaledBalance: pos.principalScaledBalance,
              costBasisAsset: basisAddr,
              costBasisSymbol: meta?.symbol ?? 'ASSET',
              costBasisDecimals: meta?.decimals ?? 18,
              costBasis: pos.costBasis,
              multiplierDeltaRaw: pos.multiplierDeltaRaw,
            };
          })
        );
        fgPositions = enriched;
        publishPositions();

        // 5. Phase 2: fetch dividend position status & cumulative locked-backing donations
        if (phase2Live) {
          const [divResults, cumDonated] = await Promise.all([
            enriched.length > 0
              ? publicClient.multicall({
                  contracts: enriched.map((p) => ({
                    address: METOKEN_DIAMOND_BASE,
                    abi: STOCK_DIVIDEND_FACET_ABI,
                    functionName: 'getDividendPosition' as const,
                    args: [meTokenAddress, p.stock] as const,
                  })),
                  allowFailure: true,
                })
              : Promise.resolve([]),
            resolvedHubAsset
              ? publicClient
                  .readContract({
                    address: METOKEN_DIAMOND_BASE,
                    abi: STOCK_DIVIDEND_FACET_ABI,
                    functionName: 'getCumulativeDividendDonations',
                    args: [meTokenAddress, resolvedHubAsset.address],
                  })
                  .catch(() => BigInt(0))
              : Promise.resolve(BigInt(0)),
          ]);

          const nextDivMap: Record<string, DividendPositionState> = {};
          divResults.forEach((res, idx) => {
            if (res.status !== 'success') return;
            const stockKey = enriched[idx].stock.toLowerCase();
            nextDivMap[stockKey] = {
              corporateActionVerified: res.result.corporateActionVerified,
              baselineInitialized: res.result.baselineInitialized,
              splitFactorWad: res.result.splitFactorWad,
              maxVerifiedMultiplier: res.result.maxVerifiedMultiplier,
              currentDividendMultiplier: res.result.currentDividendMultiplier,
              principalDividendScaledBalance:
                res.result.principalDividendScaledBalance,
              harvestableDividendRaw: res.result.harvestableDividendRaw,
              cumulativeDonated: res.result.cumulativeDonated,
            };
          });
          if (isStale()) return;
          setDividendPositionsByStock(nextDivMap);
          setCumulativeDividendDonated(cumDonated);
        } else {
          if (isStale()) return;
          setDividendPositionsByStock({});
          setCumulativeDividendDonated(BigInt(0));
        }
      } else {
        if (isStale()) return;
        setApprovedStockSet(new Set());
        setPositions([]);
        setDividendPositionsByStock({});
        if (phase2Live && resolvedHubAsset) {
          const cumDonated = await publicClient
            .readContract({
              address: METOKEN_DIAMOND_BASE,
              abi: STOCK_DIVIDEND_FACET_ABI,
              functionName: 'getCumulativeDividendDonations',
              args: [meTokenAddress, resolvedHubAsset.address],
            })
            .catch(() => BigInt(0));
          if (isStale()) return;
          setCumulativeDividendDonated(cumDonated);
        } else {
          setCumulativeDividendDonated(BigInt(0));
        }
      }
    } catch (err) {
      if (isStale()) return;
      logger.error('Failed to read StockFacet state:', err);
      setError(err instanceof Error ? err.message : 'Failed to load Stock Vault state');
    } finally {
      if (!isStale()) {
        setLoading(false);
      }
    }
  }, [meTokenAddress, catalogKey]);

  useEffect(() => {
    refetch();
  }, [refetch]);

  const sendDiamondCalls = useCallback(
    async (
      calls: Array<{ target: Address; data: `0x${string}`; value?: bigint }>,
      successTitle: string,
      successDesc: string,
      requiresEligibility = false,
      alreadyGuarded = false
    ) => {
      if (!client) {
        toast({
          title: 'Wallet Not Connected',
          description: 'Please sign in to manage your Stock Vault.',
          variant: 'destructive',
        });
        return null;
      }

      if (!alreadyGuarded) {
        if (submittingRef.current) return null;
        submittingRef.current = true;
        setIsSubmitting(true);
      }
      try {
        if (requiresEligibility && !(await authorizeExposure(client.account.address))) {
          throw new Error('Verify Stock Vault eligibility before starting this transaction.');
        }

        const uoPayload =
          calls.length === 1
            ? {
                target: calls[0].target,
                data: appendBuilderCode(calls[0].data),
                value: calls[0].value ?? BigInt(0),
              }
            : calls.map((c) => ({
                target: c.target,
                data: appendBuilderCode(c.data),
                value: c.value ?? BigInt(0),
              }));

        const gasContext = getGasContext('usdc');
        let uo;
        try {
          uo = await client.sendUserOperation({
            uo: uoPayload as any,
            context: gasContext.context,
          });
        } catch (err) {
          if (gasContext.context) {
            logger.warn('Sponsored StockFacet call failed, retrying with standard gas...', err);
            uo = await client.sendUserOperation({ uo: uoPayload as any });
          } else {
            throw err;
          }
        }

        const txHash = await client.waitForUserOperationTransaction({ hash: uo.hash });
        toast({ title: successTitle, description: successDesc });
        if (
          meTokenAddress &&
          activeMeTokenRef.current?.toLowerCase() ===
            meTokenAddress.toLowerCase()
        ) {
          await refetch();
        }
        return txHash;
      } catch (err) {
        logger.error('StockFacet transaction failed:', err);
        toast({
          title: 'Transaction Failed',
          description: err instanceof Error ? err.message : 'Unknown error',
          variant: 'destructive',
        });
        return null;
      } finally {
        if (!alreadyGuarded) {
          submittingRef.current = false;
          setIsSubmitting(false);
        }
      }
    },
    [authorizeExposure, client, getGasContext, meTokenAddress, refetch, toast]
  );

  const configureStrategy = useCallback(
    async (input: ConfigureStockStrategyInput) => {
      if (!meTokenAddress) return null;
      const data = encodeFunctionData({
        abi: STOCK_FACET_ABI,
        functionName: 'configureStockStrategy',
        args: [
          meTokenAddress,
          input.mode,
          input.feeToStockBps,
          input.maxSlippageBps,
          input.allowKeeperExecution,
          input.beneficiary,
          input.basketStocks,
          input.basketWeightsBps,
        ],
      });
      return sendDiamondCalls(
        [{ target: METOKEN_DIAMOND_BASE, data }],
        'Stock Vault Configured',
        'Your Creator Retirement Fund basket has been saved on Base.',
        true
      );
    },
    [meTokenAddress, sendDiamondCalls]
  );

  const disableStrategy = useCallback(async () => {
    if (!meTokenAddress) return null;
    const data = encodeFunctionData({
      abi: STOCK_FACET_ABI,
      functionName: 'disableStockStrategy',
      args: [meTokenAddress],
    });
    return sendDiamondCalls(
      [{ target: METOKEN_DIAMOND_BASE, data }],
      'Stock Strategy Disabled',
      'Fee routing to stocks has been paused for your MeToken.'
    );
  }, [meTokenAddress, sendDiamondCalls]);

  const fundVault = useCallback(
    async (asset: Address, amount: bigint) => {
      if (!meTokenAddress) return null;
      const approveData = encodeFunctionData({
        abi: ERC20_METADATA_ABI,
        functionName: 'approve',
        args: [METOKEN_DIAMOND_BASE, amount],
      });
      const fundData = encodeFunctionData({
        abi: STOCK_FACET_ABI,
        functionName: 'fundStockVault',
        args: [meTokenAddress, asset, amount],
      });
      return sendDiamondCalls(
        [
          { target: asset, data: approveData },
          { target: METOKEN_DIAMOND_BASE, data: fundData },
        ],
        'Stock Vault Funded',
        'Stablecoins deposited into your pending stock conversion queue.',
        true
      );
    },
    [meTokenAddress, sendDiamondCalls]
  );

  const withdrawStock = useCallback(
    async (stock: Address, rawAmount: bigint, recipient: Address = zeroAddress) => {
      if (!meTokenAddress || submittingRef.current) return null;

      // Resolve exact on-chain payout address and require a non-zero destination before preflight
      const resolvedRecipient =
        recipient && recipient.toLowerCase() !== zeroAddress
          ? recipient
          : config?.beneficiary &&
              config.beneficiary.toLowerCase() !== zeroAddress
            ? config.beneficiary
            : meTokenOwner ?? null;

      if (!resolvedRecipient || resolvedRecipient.toLowerCase() === zeroAddress) {
        toast({
          title: 'Withdrawal Blocked',
          description:
            'Payout wallet destination is still loading or unavailable. Refresh and try again.',
          variant: 'destructive',
        });
        return null;
      }

      // Acquire submission guard BEFORE awaiting preflight so repeated clicks during
      // slow RPC preflight calls cannot trigger overlapping preflights or duplicate UserOps.
      submittingRef.current = true;
      setIsSubmitting(true);
      try {
        // Run B20 withdrawal preflight against the exact recipient encoded in calldata (zero oracle reads)
        if (typeof publicClient.multicall === 'function') {
          const preflight = await runB20WithdrawalPreflight({
            publicClient,
            tokenAddress: stock,
            diamondAddress: METOKEN_DIAMOND_BASE,
            recipient: resolvedRecipient,
          });
          if (!preflight.ok) {
            toast({
              title: 'Withdrawal Blocked',
              description: preflight.reason,
              variant: 'destructive',
            });
            return null;
          }
        }

        const data = encodeFunctionData({
          abi: STOCK_FACET_ABI,
          functionName: 'withdrawStock',
          args: [meTokenAddress, stock, rawAmount, resolvedRecipient],
        });
        return await sendDiamondCalls(
          [{ target: METOKEN_DIAMOND_BASE, data }],
          'Stock Withdrawn',
          'Tokenized shares transferred to your eligible beneficiary wallet.',
          false,
          true
        );
      } catch (err) {
        logger.error('Stock withdrawal preflight failed:', err);
        toast({
          title: 'Withdrawal Blocked',
          description: err instanceof Error ? err.message : 'Unknown error',
          variant: 'destructive',
        });
        return null;
      } finally {
        submittingRef.current = false;
        setIsSubmitting(false);
      }
    },
    [config?.beneficiary, meTokenAddress, meTokenOwner, sendDiamondCalls, toast]
  );

  const withdrawPendingFees = useCallback(
    async (asset: Address, amount: bigint, recipient: Address = zeroAddress) => {
      if (!meTokenAddress) return null;
      const data = encodeFunctionData({
        abi: STOCK_FACET_ABI,
        functionName: 'withdrawPendingStockFees',
        args: [meTokenAddress, asset, amount, recipient],
      });
      return sendDiamondCalls(
        [{ target: METOKEN_DIAMOND_BASE, data }],
        'Pending Fees Withdrawn',
        'Unconverted stablecoin fees withdrawn to your wallet.'
      );
    },
    [meTokenAddress, sendDiamondCalls]
  );

  const syncDividendBaseline = useCallback(
    async (stock: Address) => {
      if (!meTokenAddress || !isPhase2Installed) return null;
      const data = encodeFunctionData({
        abi: STOCK_DIVIDEND_FACET_ABI,
        functionName: 'syncDividendPrincipalBaseline',
        args: [meTokenAddress, stock],
      });
      return sendDiamondCalls(
        [{ target: METOKEN_DIAMOND_BASE, data }],
        'Dividend Baseline Synced',
        'Your principal baseline is snapshotted so future verified dividends can be harvested into locked backing.'
      );
    },
    [meTokenAddress, isPhase2Installed, sendDiamondCalls]
  );

  const configureHybridIndex = useCallback(
    async (input: ConfigureHybridIndexInput) => {
      if (!meTokenAddress || !isPhase3Installed) return null;
      const data = encodeFunctionData({
        abi: STOCK_INDEX_FACET_ABI,
        functionName: 'configureHybridIndex',
        args: [
          {
            meToken: meTokenAddress,
            feeToStockBps: input.feeToStockBps,
            maxSlippageBps: input.maxSlippageBps,
            targetStockBps: input.targetStockBps,
            driftThresholdBps: input.driftThresholdBps,
            rebalanceCooldown: input.rebalanceCooldown,
            allowKeeperExecution: input.allowKeeperExecution,
            beneficiary: input.beneficiary,
            basketStocks: input.basketStocks,
            basketWeightsBps: input.basketWeightsBps,
          },
        ],
      });
      return sendDiamondCalls(
        [{ target: METOKEN_DIAMOND_BASE, data }],
        'Stock Index Saved',
        'Your 2–5 stock index strategy and rebalance targets are live on Base.',
        true
      );
    },
    [meTokenAddress, isPhase3Installed, sendDiamondCalls]
  );

  const lookupCustomStock = useCallback(
    async (stock: Address): Promise<StockPositionState | null> => {
      if (!meTokenAddress || !isFacetInstalled) return null;
      const [pos, assetCfg] = await Promise.all([
        publicClient.readContract({
          address: METOKEN_DIAMOND_BASE,
          abi: STOCK_FACET_ABI,
          functionName: 'getCreatorStockPosition',
          args: [meTokenAddress, stock],
        }),
        publicClient.readContract({
          address: METOKEN_DIAMOND_BASE,
          abi: STOCK_FACET_ABI,
          functionName: 'getStockAssetConfig',
          args: [stock],
        }),
      ]);
      const basisAddr =
        pos.costBasisAsset && pos.costBasisAsset !== zeroAddress
          ? pos.costBasisAsset
          : hubAsset?.address ?? zeroAddress;
      const basisMeta =
        basisAddr !== zeroAddress ? await resolveAssetMetadata(basisAddr) : null;
      const inActiveBasket = Boolean(
        config?.basketStocks.some(
          (s) => s.toLowerCase() === stock.toLowerCase()
        )
      );
      return {
        stock,
        stockDecimals: Number(assetCfg.decimals) > 0 ? Number(assetCfg.decimals) : 8,
        inActiveBasket,
        isApproved: Boolean(assetCfg.active),
        rawBalance: pos.rawBalance,
        scaledBalance: pos.scaledBalance,
        currentMultiplier: pos.currentMultiplier,
        principalScaledBalance: pos.principalScaledBalance,
        costBasisAsset: basisAddr,
        costBasisSymbol: basisMeta?.symbol ?? 'ASSET',
        costBasisDecimals: basisMeta?.decimals ?? 18,
        costBasis: pos.costBasis,
        multiplierDeltaRaw: pos.multiplierDeltaRaw,
      };
    },
    [meTokenAddress, isFacetInstalled, hubAsset, config]
  );

  const lookupCustomPendingFee = useCallback(
    async (asset: Address): Promise<PendingFeeBalance | null> => {
      if (!meTokenAddress || !isFacetInstalled) return null;
      const [amount, meta] = await Promise.all([
        publicClient.readContract({
          address: METOKEN_DIAMOND_BASE,
          abi: STOCK_FACET_ABI,
          functionName: 'getPendingStockFees',
          args: [meTokenAddress, asset],
        }),
        resolveAssetMetadata(asset),
      ]);
      const isCurrentHub = Boolean(
        hubAsset && asset.toLowerCase() === hubAsset.address.toLowerCase()
      );
      return {
        asset,
        symbol: meta.symbol,
        decimals: meta.decimals,
        amount,
        isCurrentHub,
      };
    },
    [meTokenAddress, isFacetInstalled, hubAsset]
  );

  return {
    isFacetInstalled,
    isPhase2Installed,
    isPhase3Installed,
    isPaused,
    maxFeeToStockBps,
    meTokenOwner,
    hubAsset,
    isHubAssetApprovedForKeeper,
    config,
    hybridIndexConfig,
    hybridIndexSnapshot,
    pendingFees,
    pendingFeeBalances,
    approvedStockSet,
    positions,
    inventoryHistoryLoading,
    inventoryHistoryIncomplete,
    dividendPositionsByStock,
    cumulativeDividendDonated,
    loading,
    isSubmitting,
    error,
    refetch,
    configureStrategy,
    configureHybridIndex,
    disableStrategy,
    fundVault,
    withdrawStock,
    withdrawPendingFees,
    syncDividendBaseline,
    lookupCustomStock,
    lookupCustomPendingFee,
  };
}
