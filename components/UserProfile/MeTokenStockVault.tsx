'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import { type Address, formatUnits, isAddress, zeroAddress } from 'viem';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  AlertTriangle,
  Building2,
  ChevronDown,
  Globe,
  Info,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { useTokenizedStocks } from '@/lib/hooks/metokens/useTokenizedStocks';
import { useMeTokenStockVault } from '@/lib/hooks/metokens/useMeTokenStockVault';
import { useStockVaultEligibility } from '@/lib/hooks/metokens/useStockVaultEligibility';
import {
  STOCK_STRATEGY_LABELS,
  StockStrategyMode,
} from '@/lib/contracts/metokens/stockFacet';
import {
  filterAndSortStockCatalog,
  getAvailableCategories,
  stockPaysDividend,
  type StockCategoryId,
  type StockSortOption,
} from '@/lib/metokens/stockCatalogFilters';
import {
  formatDistributionMultiplier,
  hasObservedDistribution,
} from '@/lib/metokens/stockDividendMetadata';
import type { MeTokenData } from '@/lib/hooks/metokens/useMeTokensSupabase';

interface MeTokenStockVaultProps {
  meToken: MeTokenData;
  walletAddress?: string;
}

interface BasketDraftItem {
  address: Address;
  symbol: string;
  name: string;
  iconUrl: string | null;
  weightPct: number;
}

/** Mobile-friendly info tooltip: works on desktop hover AND mobile tap. */
function InfoTip({ label, content }: { label: string; content: string }) {
  const [open, setOpen] = useState(false);

  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setOpen((prev) => !prev);
          }}
          className="inline-flex items-center justify-center rounded-full p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring align-middle shrink-0"
        >
          <Info className="h-3.5 w-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        className="max-w-[260px] text-xs leading-relaxed font-normal"
      >
        {content}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Dividend badge with a tap/hover tooltip showing onchain distribution evidence.
 * Rendered only for curated payers; the multiplier hint never classifies by itself,
 * so splits on non-payers can't produce false distribution claims.
 */
function DividendBadgeTip({
  observed,
  multiplier,
}: {
  observed: boolean;
  multiplier?: number;
}) {
  const [open, setOpen] = useState(false);
  const content =
    observed && typeof multiplier === 'number'
      ? `Pays dividends — onchain distributions already flowing (${formatDistributionMultiplier(multiplier)}×)`
      : 'Pays dividends — no onchain distribution recorded yet';
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <span
          role="button"
          tabIndex={0}
          aria-label="About this stock's dividends"
          onClick={(e) => {
            e.stopPropagation();
            setOpen((prev) => !prev);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setOpen((prev) => !prev);
            }
          }}
          className="inline-flex cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
            Dividend
          </Badge>
        </span>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        className="max-w-[260px] text-xs leading-relaxed font-normal"
      >
        {content}
      </TooltipContent>
    </Tooltip>
  );
}

/** Renders the stock's Coinbase logo when available, falling back to a clean ticker badge. */
function StockAvatar({
  iconUrl,
  symbol,
  name,
}: {
  iconUrl?: string | null;
  symbol: string;
  name?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const initials = symbol.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || 'ST';

  if (iconUrl && !imgFailed) {
    return (
      <img
        src={iconUrl}
        alt={name ? `${name} logo` : `${symbol} logo`}
        className="h-8 w-8 rounded-full object-cover bg-muted border shrink-0"
        loading="lazy"
        onError={() => setImgFailed(true)}
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className="h-8 w-8 rounded-full bg-primary/10 text-primary border border-primary/20 flex items-center justify-center text-xs font-semibold shrink-0"
    >
      {initials}
    </div>
  );
}

export function MeTokenStockVault({
  meToken,
  walletAddress,
}: MeTokenStockVaultProps) {
  const meTokenAddress = meToken.address as Address;
  const eligibility = useStockVaultEligibility();

  const {
    stocks: catalog,
    loading: catalogLoading,
    error: catalogError,
  } = useTokenizedStocks(eligibility.authHeaders);

  const catalogAddresses = useMemo(
    () => catalog.map((t) => t.contractAddress as Address),
    [catalog]
  );

  const {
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
    pendingFeeBalances,
    approvedStockSet,
    positions,
    inventoryHistoryIncomplete,
    dividendPositionsByStock,
    cumulativeDividendDonated,
    loading: vaultLoading,
    error: vaultError,
    isSubmitting,
    refetch,
    configureStrategy,
    configureHybridIndex,
    disableStrategy,
    withdrawStock,
    withdrawPendingFees,
    syncDividendBaseline,
    lookupCustomStock,
    lookupCustomPendingFee,
  } = useMeTokenStockVault(meTokenAddress, catalogAddresses, eligibility.authorizeExposure);

  const [selectedMode, setSelectedMode] = useState<StockStrategyMode>(
    StockStrategyMode.RETIREMENT_VAULT
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] =
    useState<StockCategoryId>('all');
  const [availableOnly, setAvailableOnly] = useState<boolean>(false);
  const [sortBy, setSortBy] = useState<StockSortOption>('available-first');
  const [visibleCatalogCount, setVisibleCatalogCount] = useState<number>(12);
  const [basketDraft, setBasketDraft] = useState<BasketDraftItem[]>([]);
  const [feeToStockPct, setFeeToStockPct] = useState<number>(0);
  const [maxSlippagePct, setMaxSlippagePct] = useState<number>(2);
  const [targetStockPct, setTargetStockPct] = useState<number>(80);
  const [driftThresholdPct, setDriftThresholdPct] = useState<number>(5);
  const [rebalanceCooldownMins, setRebalanceCooldownMins] =
    useState<number>(60);
  const [allowKeeper, setAllowKeeper] = useState<boolean>(true);
  const [beneficiaryInput, setBeneficiaryInput] = useState<string>(
    walletAddress ?? ''
  );
  const [showAdvancedSettings, setShowAdvancedSettings] =
    useState<boolean>(false);
  const [showRecoverySection, setShowRecoverySection] =
    useState<boolean>(false);
  const [useCustomRecoveryRecipient, setUseCustomRecoveryRecipient] =
    useState<boolean>(false);
  const [customAssetInput, setCustomAssetInput] = useState<string>('');
  const [customQueriedContext, setCustomQueriedContext] = useState<{
    meToken: string;
    asset: string;
  } | null>(null);
  const [recoveryRecipientInput, setRecoveryRecipientInput] =
    useState<string>('');
  const [customStockResult, setCustomStockResult] = useState<
    Awaited<ReturnType<typeof lookupCustomStock>>
  >(null);
  const [customFeeResult, setCustomFeeResult] = useState<
    Awaited<ReturnType<typeof lookupCustomPendingFee>>
  >(null);
  const [customLookupError, setCustomLookupError] = useState<string | null>(
    null
  );
  const [isLookingUpCustom, setIsLookingUpCustom] = useState<boolean>(false);
  const lookupSeqRef = useRef<number>(0);

  // Invalidate any in-flight lookups and reset all strategy draft & recovery inputs whenever
  // the active MeToken changes so a previous vault's payout wallet or basket can never bleed over.
  useEffect(() => {
    lookupSeqRef.current += 1;
    setSelectedMode(StockStrategyMode.RETIREMENT_VAULT);
    setBasketDraft([]);
    setFeeToStockPct(0);
    setMaxSlippagePct(2);
    setTargetStockPct(80);
    setDriftThresholdPct(5);
    setRebalanceCooldownMins(60);
    setAllowKeeper(true);
    setBeneficiaryInput(walletAddress ?? '');
    setShowAdvancedSettings(false);
    setUseCustomRecoveryRecipient(false);
    setRecoveryRecipientInput('');
    setCustomAssetInput('');
    setIsLookingUpCustom(false);
    setCustomStockResult(null);
    setCustomFeeResult(null);
    setCustomQueriedContext(null);
    setCustomLookupError(null);
  }, [meTokenAddress, walletAddress]);

  // Sync draft state from on-chain config when available (preserving explicit 0% fee shares)
  useEffect(() => {
    if (!config) return;
    if (
      config.mode === StockStrategyMode.HYBRID_INDEX ||
      config.mode === StockStrategyMode.DIVIDEND_BUYBACK ||
      config.mode === StockStrategyMode.RETIREMENT_VAULT
    ) {
      setSelectedMode(config.mode);
    } else {
      setSelectedMode(StockStrategyMode.RETIREMENT_VAULT);
    }
    if (config.targetStockBps > 0) {
      setTargetStockPct(config.targetStockBps / 100);
    }
    if (hybridIndexConfig) {
      if (hybridIndexConfig.targetStockBps > 0) {
        setTargetStockPct(hybridIndexConfig.targetStockBps / 100);
      }
      if (hybridIndexConfig.driftThresholdBps > 0) {
        setDriftThresholdPct(hybridIndexConfig.driftThresholdBps / 100);
      }
      if (hybridIndexConfig.rebalanceCooldown > 0) {
        setRebalanceCooldownMins(
          Math.max(1, Math.round(hybridIndexConfig.rebalanceCooldown / 60))
        );
      }
    }
    setFeeToStockPct(
      config.enabled
        ? config.feeToStockBps / 100
        : Math.min(25, maxFeeToStockBps / 100)
    );
    if (config.maxSlippageBps > 0) {
      setMaxSlippagePct(config.maxSlippageBps / 100);
    }
    setAllowKeeper(config.allowKeeperExecution);
    if (config.beneficiary && config.beneficiary !== zeroAddress) {
      setBeneficiaryInput(config.beneficiary);
    }
    if (config.basketStocks.length > 0) {
      setBasketDraft(
        config.basketStocks.map((addr, idx) => {
          const match = catalog.find(
            (t) => t.contractAddress.toLowerCase() === addr.toLowerCase()
          );
          return {
            address: addr,
            symbol: match?.symbol ?? `${addr.slice(0, 6)}...${addr.slice(-4)}`,
            name: match?.name ?? 'Tokenized Stock',
            iconUrl: match?.iconUrl ?? null,
            weightPct: (config.basketWeightsBps[idx] ?? 0) / 100,
          };
        })
      );
    }
  }, [config, hybridIndexConfig, catalog, maxFeeToStockBps]);

  const handleCustomAssetInputChange = (value: string) => {
    lookupSeqRef.current += 1;
    setCustomAssetInput(value);
    setIsLookingUpCustom(false);
    setCustomStockResult(null);
    setCustomFeeResult(null);
    setCustomQueriedContext(null);
    setCustomLookupError(null);
  };

  const handleLookupCustomAsset = async (overrideAddress?: string) => {
    const trimmed = (overrideAddress ?? customAssetInput).trim();
    if (!isAddress(trimmed)) return;
    const seq = ++lookupSeqRef.current;
    const reqMeToken = meTokenAddress.toLowerCase();

    setIsLookingUpCustom(true);
    setCustomStockResult(null);
    setCustomFeeResult(null);
    setCustomQueriedContext(null);
    setCustomLookupError(null);
    try {
      const addr = trimmed as Address;
      const [stockPos, feeBal] = await Promise.all([
        lookupCustomStock(addr),
        lookupCustomPendingFee(addr),
      ]);
      if (seq !== lookupSeqRef.current) return;
      setCustomStockResult(stockPos);
      setCustomFeeResult(feeBal);
      setCustomQueriedContext({
        meToken: reqMeToken,
        asset: addr.toLowerCase(),
      });
    } catch (err) {
      if (seq !== lookupSeqRef.current) return;
      setCustomLookupError(
        err instanceof Error
          ? err.message
          : 'Could not check balance for this token address'
      );
    } finally {
      if (seq === lookupSeqRef.current) {
        setIsLookingUpCustom(false);
      }
    }
  };

  const trimmedRecoveryRecipient = useCustomRecoveryRecipient
    ? recoveryRecipientInput.trim()
    : '';
  const isCustomRecoveryRecipientValid =
    isAddress(trimmedRecoveryRecipient) &&
    trimmedRecoveryRecipient.toLowerCase() !== zeroAddress;
  const isRecoveryRecipientValid = useCustomRecoveryRecipient
    ? isCustomRecoveryRecipientValid
    : true;

  const hasLoadedVaultConfig = !vaultLoading && !vaultError && config !== null;

  const defaultRecoveryDestination: Address | null = !hasLoadedVaultConfig
    ? null
    : config.beneficiary && config.beneficiary !== zeroAddress
      ? config.beneficiary
      : meTokenOwner && meTokenOwner !== zeroAddress
        ? meTokenOwner
        : null;

  const effectiveRecoveryDestination: Address | null = useCustomRecoveryRecipient
    ? isCustomRecoveryRecipientValid
      ? (trimmedRecoveryRecipient as Address)
      : null
    : defaultRecoveryDestination;

  const canSubmitRecoveryWithdrawal = Boolean(
    isRecoveryRecipientValid && effectiveRecoveryDestination
  );

  const recoveryResultsFresh = Boolean(
    customQueriedContext &&
      customQueriedContext.meToken === meTokenAddress.toLowerCase() &&
      customQueriedContext.asset === customAssetInput.trim().toLowerCase()
  );

  const handleRecoverStock = async (stock: Address, rawAmount: bigint) => {
    if (!effectiveRecoveryDestination || !recoveryResultsFresh) return;
    const reqSeq = lookupSeqRef.current;
    const txHash = await withdrawStock(
      stock,
      rawAmount,
      effectiveRecoveryDestination
    );
    if (txHash && reqSeq === lookupSeqRef.current) {
      await handleLookupCustomAsset(stock);
    }
  };

  const handleRecoverPendingFees = async (asset: Address, amount: bigint) => {
    if (!effectiveRecoveryDestination || !recoveryResultsFresh) return;
    const reqSeq = lookupSeqRef.current;
    const txHash = await withdrawPendingFees(
      asset,
      amount,
      effectiveRecoveryDestination
    );
    if (txHash && reqSeq === lookupSeqRef.current) {
      await handleLookupCustomAsset(asset);
    }
  };

  const availableCategories = useMemo(
    () => getAvailableCategories(catalog),
    [catalog]
  );

  const fullFilteredCatalog = useMemo(
    () =>
      filterAndSortStockCatalog({
        catalog,
        approvedStockSet,
        isFacetInstalled,
        category: selectedCategory,
        availableOnly,
        searchQuery,
        sortBy,
      }),
    [
      catalog,
      approvedStockSet,
      isFacetInstalled,
      selectedCategory,
      availableOnly,
      searchQuery,
      sortBy,
    ]
  );

  const visibleCatalog = useMemo(
    () => fullFilteredCatalog.slice(0, visibleCatalogCount),
    [fullFilteredCatalog, visibleCatalogCount]
  );

  // Reset pagination whenever filters/search change
  useEffect(() => {
    setVisibleCatalogCount(12);
  }, [selectedCategory, availableOnly, searchQuery, sortBy]);

  const submittedWeightsBps = useMemo(
    () => basketDraft.map((item) => Math.round((Number(item.weightPct) || 0) * 100)),
    [basketDraft]
  );

  const totalWeightBps = useMemo(
    () => submittedWeightsBps.reduce((sum, w) => sum + w, 0),
    [submittedWeightsBps]
  );

  const hasAllPositiveWeights = useMemo(
    () => submittedWeightsBps.every((w) => w > 0),
    [submittedWeightsBps]
  );

  const totalWeightPct = totalWeightBps / 100;
  const formattedTotalWeight =
    totalWeightBps % 100 === 0
      ? `${totalWeightPct.toFixed(0)}%`
      : `${totalWeightPct.toFixed(2)}%`;
  const weightDeltaBps = 10_000 - totalWeightBps;
  const formattedWeightDelta =
    Math.abs(weightDeltaBps) % 100 === 0
      ? `${(Math.abs(weightDeltaBps) / 100).toFixed(0)}%`
      : `${(Math.abs(weightDeltaBps) / 100).toFixed(2)}%`;

  const maxAllowedFeePct = isFacetInstalled ? maxFeeToStockBps / 100 : 50;

  const handleAddStock = (
    address: string,
    symbol: string,
    name: string,
    iconUrl: string | null = null
  ) => {
    if (basketDraft.length >= 5) return;
    if (
      basketDraft.some((b) => b.address.toLowerCase() === address.toLowerCase())
    ) {
      return;
    }
    const next = [
      ...basketDraft,
      { address: address as Address, symbol, name, iconUrl, weightPct: 0 },
    ];
    // Evenly split weights when adding a new stock
    const baseWeight = Math.floor(100 / next.length);
    const remainder = 100 - baseWeight * next.length;
    setBasketDraft(
      next.map((item, idx) => ({
        ...item,
        weightPct: baseWeight + (idx === 0 ? remainder : 0),
      }))
    );
  };

  const handleRemoveStock = (address: Address) => {
    setBasketDraft((prev) =>
      prev.filter((b) => b.address.toLowerCase() !== address.toLowerCase())
    );
  };

  const handleWeightChange = (address: Address, value: string) => {
    const parsed = Math.max(0, Math.min(100, Number(value) || 0));
    setBasketDraft((prev) =>
      prev.map((item) =>
        item.address.toLowerCase() === address.toLowerCase()
          ? { ...item, weightPct: parsed }
          : item
      )
    );
  };

  const allDraftStocksApproved = useMemo(() => {
    if (!isFacetInstalled) return true;
    return basketDraft.every((item) =>
      approvedStockSet.has(item.address.toLowerCase())
    );
  }, [isFacetInstalled, basketDraft, approvedStockSet]);

  const effectiveMode =
    selectedMode === StockStrategyMode.HYBRID_INDEX && isPhase3Installed
      ? StockStrategyMode.HYBRID_INDEX
      : selectedMode === StockStrategyMode.DIVIDEND_BUYBACK && isPhase2Installed
        ? StockStrategyMode.DIVIDEND_BUYBACK
        : StockStrategyMode.RETIREMENT_VAULT;

  const isDividendBuybackMode =
    effectiveMode === StockStrategyMode.DIVIDEND_BUYBACK;
  const isHybridIndexMode = effectiveMode === StockStrategyMode.HYBRID_INDEX;
  const minBasketSize = isHybridIndexMode ? 2 : 1;

  // Resolve dividend eligibility for each basket item using catalog metadata when present,
  // falling back to curated ticker lookup (never inferred from onchain multiplier > 1).
  const isBasketItemDividendPayer = (item: BasketDraftItem): boolean => {
    const match = catalog.find(
      (s) => s.contractAddress.toLowerCase() === item.address.toLowerCase()
    );
    return stockPaysDividend(match ?? { symbol: item.symbol });
  };

  const nonDividendBasketItems = useMemo(
    () => basketDraft.filter((item) => !isBasketItemDividendPayer(item)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [basketDraft, catalog]
  );

  const handleRemoveNonDividendStocks = () => {
    const remaining = basketDraft.filter((item) => isBasketItemDividendPayer(item));
    if (remaining.length === 0) {
      setBasketDraft([]);
      return;
    }
    const baseWeight = Math.floor(100 / remaining.length);
    const remainder = 100 - baseWeight * remaining.length;
    setBasketDraft(
      remaining.map((item, idx) => ({
        ...item,
        weightPct: baseWeight + (idx === 0 ? remainder : 0),
      }))
    );
  };

  const handleSelectMode = (mode: StockStrategyMode) => {
    setSelectedMode(mode);
    if (mode === StockStrategyMode.DIVIDEND_BUYBACK) {
      if (availableCategories.some((c) => c.id === 'dividends')) {
        setSelectedCategory('dividends');
      }
      setSortBy('dividends-first');
    } else {
      setSelectedCategory((prev) => (prev === 'dividends' ? 'all' : prev));
      setSortBy((prev) => (prev === 'dividends-first' ? 'available-first' : prev));
    }
  };

  const canSubmitStrategy =
    isFacetInstalled &&
    !!eligibility.authHeaders &&
    !isPaused &&
    !isSubmitting &&
    basketDraft.length >= minBasketSize &&
    basketDraft.length <= 5 &&
    allDraftStocksApproved &&
    hasAllPositiveWeights &&
    totalWeightBps === 10_000 &&
    feeToStockPct >= 0 &&
    feeToStockPct <= maxAllowedFeePct &&
    maxSlippagePct > 0 &&
    maxSlippagePct <= 10 &&
    (!isHybridIndexMode ||
      (targetStockPct >= 1 &&
        targetStockPct <= 100 &&
        driftThresholdPct >= 0.5 &&
        driftThresholdPct <= 50 &&
        rebalanceCooldownMins >= 1)) &&
    (!beneficiaryInput || isAddress(beneficiaryInput));

  const hasPriorVaultConfig = Boolean(
    config?.beneficiary && config.beneficiary !== zeroAddress
  );
  const requiresLegacyBackfillForKeeper =
    isHybridIndexMode &&
    isPhase3Installed &&
    hasPriorVaultConfig &&
    !hybridIndexConfig?.trackedStocksSynced;

  const effectiveAllowKeeper =
    allowKeeper &&
    (!isFacetInstalled || isHubAssetApprovedForKeeper) &&
    !requiresLegacyBackfillForKeeper;

  const handleSaveStrategy = async () => {
    if (!canSubmitStrategy) return;
    const beneficiary = (
      beneficiaryInput && isAddress(beneficiaryInput)
        ? beneficiaryInput
        : zeroAddress
    ) as Address;

    if (isHybridIndexMode) {
      await configureHybridIndex({
        feeToStockBps: Math.round(feeToStockPct * 100),
        maxSlippageBps: Math.round(maxSlippagePct * 100),
        targetStockBps: Math.round(targetStockPct * 100),
        driftThresholdBps: Math.round(driftThresholdPct * 100),
        rebalanceCooldown: Math.round(rebalanceCooldownMins * 60),
        allowKeeperExecution: effectiveAllowKeeper,
        beneficiary,
        basketStocks: basketDraft.map((b) => b.address),
        basketWeightsBps: submittedWeightsBps,
      });
      return;
    }

    await configureStrategy({
      mode: effectiveMode,
      feeToStockBps: Math.round(feeToStockPct * 100),
      maxSlippageBps: Math.round(maxSlippagePct * 100),
      allowKeeperExecution: effectiveAllowKeeper,
      beneficiary,
      basketStocks: basketDraft.map((b) => b.address),
      basketWeightsBps: submittedWeightsBps,
    });
  };

  const modeDisplayName = (mode: StockStrategyMode) => {
    if (mode === StockStrategyMode.RETIREMENT_VAULT) return 'Save Stocks';
    if (mode === StockStrategyMode.DIVIDEND_BUYBACK) return 'Dividend Buyback';
    if (mode === StockStrategyMode.HYBRID_INDEX) return 'Stock Index';
    return STOCK_STRATEGY_LABELS[mode];
  };

  return (
    <TooltipProvider delayDuration={150}>
      <div className="space-y-5">
        {/* Header & Summary */}
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-3 pb-3">
            <div className="space-y-1 min-w-0">
              <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
                <Building2 className="h-5 w-5 shrink-0" />
                <span>Creator Stock Vault</span>
                <InfoTip
                  label="About Creator Stock Vault"
                  content={`Powered by Coinbase Tokenized Stocks on Base. A slice of your ${meToken.symbol} trading fees is routed into stocks you pick, while stablecoins remain the backing floor for your token.`}
                />
              </CardTitle>
              <CardDescription className="text-xs sm:text-sm">
                Invest a portion of your {meToken.symbol} fees into real-world
                stocks.
              </CardDescription>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <Badge
                variant={isFacetInstalled ? 'default' : 'secondary'}
                className="text-xs"
              >
                {isFacetInstalled ? 'Live' : 'Preview'}
              </Badge>
              <Button
                variant="outline"
                size="icon"
                className="h-8 w-8"
                onClick={refetch}
                disabled={vaultLoading}
                title="Refresh Stock Vault"
              >
                <RefreshCw
                  className={`h-4 w-4 ${vaultLoading ? 'animate-spin' : ''}`}
                />
              </Button>
            </div>
          </CardHeader>

          <CardContent className="space-y-4">
            {/* Compact Eligibility Note */}
            <div className="flex items-center gap-2 rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              <Globe className="h-3.5 w-3.5 shrink-0" />
              <span>Available for non-US creators</span>
              <InfoTip
                label="Eligibility details"
                content="Tokenized stocks follow Regulation S rules and are restricted for US persons. Your core creator token stays open globally — US fans can still buy and sell normally."
              />
            </div>

            {isFacetInstalled && !eligibility.authHeaders && (
              <Alert>
                <ShieldCheck className="h-4 w-4" />
                <AlertTitle>Stock Vault pilot access</AlertTitle>
                <AlertDescription className="space-y-2">
                  <p>
                    New stock activity is available to invited accounts in
                    supported locations. Sign in to check access. Withdrawals and
                    recovery of any existing holdings remain available.
                  </p>
                  {eligibility.inviteStatus === 'requested' && !eligibility.error && (
                    <p role="status" className="text-xs font-medium text-foreground">
                      Your pilot access request is on the waitlist for review.
                      Re-check eligibility once approved.
                    </p>
                  )}
                  {eligibility.error && <p role="alert">{eligibility.error}</p>}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={
                        !eligibility.canCheck ||
                        eligibility.isChecking ||
                        eligibility.isRequesting ||
                        isSubmitting
                      }
                      onClick={() => void eligibility.checkEligibility()}
                    >
                      {eligibility.isChecking
                        ? 'Checking eligibility…'
                        : 'Check eligibility'}
                    </Button>
                    {eligibility.canRequestAccess && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={
                          !eligibility.canCheck ||
                          eligibility.isRequesting ||
                          eligibility.isChecking ||
                          isSubmitting
                        }
                        onClick={() =>
                          void eligibility.requestAccess(meTokenAddress)
                        }
                      >
                        {eligibility.isRequesting
                          ? 'Requesting access…'
                          : 'Request pilot access'}
                      </Button>
                    )}
                  </div>
                </AlertDescription>
              </Alert>
            )}

            {!isFacetInstalled && !vaultLoading && (
              <Alert>
                <AlertTriangle className="h-4 w-4" />
                <AlertTitle className="text-sm">Upgrade Pending</AlertTitle>
                <AlertDescription className="text-xs">
                  You can browse stocks and preview your basket now. Saving
                  unlocks once the Base upgrade completes.
                </AlertDescription>
              </Alert>
            )}

            {/* Live Vault Summary */}
            {isFacetInstalled && (
              <div
                className={`grid grid-cols-2 gap-3 ${
                  isPhase2Installed ? 'lg:grid-cols-4' : 'sm:grid-cols-3'
                }`}
              >
                <div className="rounded-lg border bg-muted/20 p-3 space-y-1.5">
                  <p className="text-xs text-muted-foreground">Strategy</p>
                  <p className="font-semibold text-sm">
                    {config?.enabled ? modeDisplayName(config.mode) : 'Not set'}
                  </p>
                  {config?.enabled && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 px-2.5 text-xs"
                      onClick={disableStrategy}
                      disabled={isSubmitting}
                    >
                      Disable Strategy
                    </Button>
                  )}
                </div>

                <div className="rounded-lg border bg-muted/20 p-3 space-y-1">
                  <div className="flex items-center gap-1">
                    <p className="text-xs text-muted-foreground">Pending Fees</p>
                    <InfoTip
                      label="About pending fees"
                      content="Fees collected from trades that are waiting to be invested into your selected stocks. You can withdraw them anytime."
                    />
                  </div>
                  {pendingFeeBalances.length === 0 ? (
                    <p className="font-semibold text-sm">—</p>
                  ) : (
                    <div className="space-y-2">
                      {pendingFeeBalances.map((fee) => (
                        <div
                          key={fee.asset}
                          className="flex flex-col items-start gap-1.5 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <p className="font-semibold text-sm break-words">
                            {Number(
                              formatUnits(fee.amount, fee.decimals)
                            ).toFixed(2)}{' '}
                            {fee.symbol}
                          </p>
                          {fee.amount > BigInt(0) && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 px-2.5 text-xs shrink-0"
                              disabled={isSubmitting}
                              onClick={() =>
                                withdrawPendingFees(fee.asset, fee.amount)
                              }
                            >
                              Withdraw
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border bg-muted/20 p-3 space-y-1">
                  <div className="flex items-center gap-1">
                    <p className="text-xs text-muted-foreground">Max Fee Cap</p>
                    <InfoTip
                      label="About max fee cap"
                      content="The maximum percentage of trading fees that can be routed into stocks."
                    />
                  </div>
                  <p className="font-semibold text-sm">
                    Up to {(maxFeeToStockBps / 100).toFixed(0)}%
                  </p>
                </div>

                {isPhase2Installed && (
                  <div className="rounded-lg border bg-muted/20 p-3 space-y-1">
                    <div className="flex items-center gap-1">
                      <p className="text-xs text-muted-foreground">
                        Dividends Donated
                      </p>
                      <InfoTip
                        label="About dividends donated"
                        content="Total stock dividends converted into stablecoins and added to your token's locked backing."
                      />
                    </div>
                    <p className="font-semibold text-sm">
                      {Number(
                        formatUnits(
                          cumulativeDividendDonated,
                          hubAsset?.decimals ?? 6
                        )
                      ).toFixed(2)}{' '}
                      {hubAsset?.symbol ?? 'USDC'}
                    </p>
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Unavailable valuation fallback for Hybrid Index */}
        {isPhase3Installed &&
          config?.enabled &&
          config?.mode === StockStrategyMode.HYBRID_INDEX &&
          !hybridIndexSnapshot && (
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <CardTitle className="text-base flex items-center gap-2">
                    <TrendingUp className="h-4 w-4" />
                    <span>Index Allocation</span>
                  </CardTitle>
                  <Badge variant="secondary" className="text-xs">
                    Valuation unavailable
                  </Badge>
                </div>
                <CardDescription className="text-xs">
                  Live USD valuation is temporarily unavailable (price feeds may
                  be paused outside market hours or the RPC request failed).
                  Direct stock withdrawals and recovery remain available below.
                </CardDescription>
              </CardHeader>
            </Card>
          )}

        {/* Live Hybrid Index Allocation (Target vs. Actual) */}
        {isPhase3Installed &&
          config?.mode === StockStrategyMode.HYBRID_INDEX &&
          hybridIndexSnapshot &&
          hybridIndexSnapshot.stocks.length > 0 && (
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <CardTitle className="text-base flex items-center gap-2">
                    <TrendingUp className="h-4 w-4" />
                    <span>Index Allocation</span>
                    <InfoTip
                      label="About index allocation"
                      content="Compares your live vault stock weights against your target index allocation using Chainlink USD prices."
                    />
                  </CardTitle>
                  <Badge
                    variant={
                      hybridIndexSnapshot.needsRebalance
                        ? 'secondary'
                        : 'default'
                    }
                    className="text-xs"
                  >
                    {hybridIndexSnapshot.needsRebalance
                      ? 'Rebalance ready'
                      : 'Balanced'}
                  </Badge>
                </div>
                <CardDescription className="text-xs">
                  Target {(hybridIndexSnapshot.targetStockBps / 100).toFixed(0)}
                  % stocks · Actual{' '}
                  {(hybridIndexSnapshot.actualStockBps / 100).toFixed(1)}%
                  stocks
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2.5">
                {hybridIndexSnapshot.stocks.map((addr, idx) => {
                  const meta = catalog.find(
                    (t) =>
                      t.contractAddress.toLowerCase() === addr.toLowerCase()
                  );
                  const targetStockWeightBps =
                    hybridIndexSnapshot.targetWeightsBps[idx] ?? 0;
                  const targetOfVaultPct =
                    (hybridIndexSnapshot.targetStockBps * targetStockWeightBps) /
                    1_000_000;
                  const actualOfVaultPct =
                    hybridIndexSnapshot.totalVaultUsdWad > BigInt(0)
                      ? Number(
                          ((hybridIndexSnapshot.stockUsdValuesWad[idx] ??
                            BigInt(0)) *
                            BigInt(10_000)) /
                            hybridIndexSnapshot.totalVaultUsdWad
                        ) / 100
                      : 0;
                  const driftPct =
                    Number(hybridIndexSnapshot.driftBps[idx] ?? BigInt(0)) /
                    100;
                  return (
                    <div
                      key={addr}
                      className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <StockAvatar
                          iconUrl={meta?.iconUrl}
                          symbol={meta?.symbol ?? addr.slice(0, 6)}
                          name={meta?.name}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <p className="font-medium text-sm">
                              {meta?.symbol ?? addr.slice(0, 10)}
                            </p>
                            {targetStockWeightBps === 0 && (
                              <Badge variant="secondary" className="text-[10px]">
                                Off-basket
                              </Badge>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {targetStockWeightBps === 0
                              ? `Actual ${actualOfVaultPct.toFixed(1)}% of vault`
                              : `Target ${targetOfVaultPct.toFixed(1)}% of vault · Actual ${actualOfVaultPct.toFixed(1)}%`}
                          </p>
                        </div>
                      </div>
                      <Badge
                        variant="outline"
                        className="text-xs shrink-0 font-mono"
                      >
                        {driftPct >= 0 ? '+' : ''}
                        {driftPct.toFixed(1)}%
                      </Badge>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          )}

        {/* Incomplete on-chain history notice (address-based recovery remains usable below) */}
        {isFacetInstalled && inventoryHistoryIncomplete && (
          <Alert>
            <AlertTriangle className="h-4 w-4" />
            <AlertTitle className="text-sm">
              Incomplete holdings history
            </AlertTitle>
            <AlertDescription className="text-xs">
              Could not load full on-chain stock history from the RPC. Showing
              cached and known holdings — if an older off-basket stock is
              missing, use Recover Unlisted Tokens below.
            </AlertDescription>
          </Alert>
        )}

        {/* Held Stock Positions */}
        {isFacetInstalled && positions.length > 0 && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <TrendingUp className="h-4 w-4" />
                <span>Your Stocks</span>
                <InfoTip
                  label="About held stocks"
                  content="Shares held in your vault. Balances automatically reflect stock splits and reinvested dividends."
                />
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {positions.map((pos) => {
                const meta = catalog.find(
                  (t) =>
                    t.contractAddress.toLowerCase() === pos.stock.toLowerCase()
                );
                const stockDecimals = pos.stockDecimals ?? meta?.decimals ?? 8;
                const scaledShares = Number(
                  formatUnits(pos.scaledBalance, stockDecimals)
                );
                const mult = Number(formatUnits(pos.currentMultiplier, 18));
                const costBasisFormatted = Number(
                  formatUnits(pos.costBasis, pos.costBasisDecimals)
                ).toFixed(2);
                const divPos =
                  dividendPositionsByStock[pos.stock.toLowerCase()];
                const harvestableFormatted = divPos
                  ? Number(
                      formatUnits(divPos.harvestableDividendRaw, stockDecimals)
                    ).toFixed(6)
                  : null;
                const needsBaselineSync = Boolean(
                  isPhase2Installed &&
                    pos.rawBalance > BigInt(0) &&
                    divPos?.corporateActionVerified &&
                    !divPos.baselineInitialized
                );

                return (
                  <div
                    key={pos.stock}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border p-3.5"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <StockAvatar
                        iconUrl={meta?.iconUrl}
                        symbol={meta?.symbol ?? pos.stock.slice(0, 6)}
                        name={meta?.name}
                      />
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-sm">
                            {meta?.symbol ?? pos.stock.slice(0, 10)}
                          </span>
                          {meta?.name && (
                            <span className="text-xs text-muted-foreground truncate">
                              {meta.name}
                            </span>
                          )}
                          {isPhase2Installed && divPos && (
                            <Badge
                              variant={
                                divPos.corporateActionVerified
                                  ? 'default'
                                  : 'secondary'
                              }
                              className="text-[10px]"
                            >
                              {divPos.corporateActionVerified
                                ? 'Verified'
                                : 'Pending verification'}
                            </Badge>
                          )}
                          {isPhase2Installed && divPos?.baselineInitialized && (
                            <Badge variant="outline" className="text-[10px]">
                              Baseline synced
                            </Badge>
                          )}
                          {!pos.inActiveBasket && (
                            <Badge variant="secondary" className="text-[10px]">
                              Not in basket
                            </Badge>
                          )}
                          {!pos.isApproved && (
                            <Badge variant="destructive" className="text-[10px]">
                              Delisted
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {scaledShares.toFixed(4)} shares · Cost:{' '}
                          {costBasisFormatted} {pos.costBasisSymbol} ·{' '}
                          {mult.toFixed(4)}x
                        </p>
                        {isPhase2Installed &&
                          divPos &&
                          divPos.harvestableDividendRaw > BigInt(0) && (
                            <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                              Ready to harvest: {harvestableFormatted} shares
                            </p>
                          )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap sm:shrink-0">
                      {needsBaselineSync && (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={isSubmitting}
                          onClick={() => syncDividendBaseline(pos.stock)}
                        >
                          Sync Baseline
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={
                          isSubmitting ||
                          pos.rawBalance === BigInt(0) ||
                          !defaultRecoveryDestination
                        }
                        onClick={() => {
                          if (!defaultRecoveryDestination) return;
                          withdrawStock(
                            pos.stock,
                            pos.rawBalance,
                            defaultRecoveryDestination
                          );
                        }}
                      >
                        Withdraw
                      </Button>
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        )}

        {/* Strategy & Basket Configurator */}
        {isFacetInstalled && eligibility.authHeaders && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <ShieldCheck className="h-4 w-4" />
              <span>Set Up Your Vault</span>
            </CardTitle>
            <CardDescription className="text-xs sm:text-sm">
              Pick a goal, choose up to 5 stocks, and set how much of your fees
              to invest.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {/* Step 1: Strategy Mode */}
            <div className="space-y-2">
              <div className="flex items-center gap-1.5">
                <Label className="text-sm font-medium">Vault Goal</Label>
                <InfoTip
                  label="About vault goals"
                  content="Choose whether to simply accumulate stocks for yourself, or automatically route verified stock dividends back into your token's locked backing."
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div
                  className={`relative rounded-lg border transition-colors ${
                    effectiveMode === StockStrategyMode.RETIREMENT_VAULT
                      ? 'border-primary bg-primary/5'
                      : 'border-border hover:bg-muted/40'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() =>
                      handleSelectMode(StockStrategyMode.RETIREMENT_VAULT)
                    }
                    className="w-full p-3 pr-9 text-left"
                  >
                    <span className="font-medium text-sm block">
                      Save Stocks
                    </span>
                    <p className="text-xs text-muted-foreground mt-1">
                      Build a stock portfolio you can withdraw anytime.
                    </p>
                  </button>
                  <div className="absolute top-2.5 right-2.5">
                    <InfoTip
                      label="About Save Stocks"
                      content="Accumulate tokenized stocks in your creator vault and withdraw your shares to your wallet anytime."
                    />
                  </div>
                </div>

                <div
                  className={`relative rounded-lg border transition-colors ${
                    effectiveMode === StockStrategyMode.DIVIDEND_BUYBACK
                      ? 'border-primary bg-primary/5'
                      : 'border-border hover:bg-muted/40'
                  } ${!isPhase2Installed ? 'opacity-60' : ''}`}
                >
                  <button
                    type="button"
                    disabled={!isPhase2Installed}
                    onClick={() =>
                      handleSelectMode(StockStrategyMode.DIVIDEND_BUYBACK)
                    }
                    className={`w-full p-3 pr-9 text-left ${
                      !isPhase2Installed ? 'cursor-not-allowed' : ''
                    }`}
                  >
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-medium text-sm">
                        Dividend Buyback
                      </span>
                      {!isPhase2Installed && (
                        <Badge variant="secondary" className="text-[10px]">
                          Coming soon
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      Turn stock dividends into stronger backing for your token.
                    </p>
                  </button>
                  <div className="absolute top-2.5 right-2.5">
                    <InfoTip
                      label="About Dividend Buyback"
                      content={`Verified dividends from your stocks are converted into ${
                        hubAsset?.symbol ?? 'stablecoins'
                      } and added to your token's locked backing — strengthening its floor while keeping your stock shares intact.`}
                    />
                  </div>
                </div>

                <div
                  className={`relative rounded-lg border transition-colors ${
                    effectiveMode === StockStrategyMode.HYBRID_INDEX
                      ? 'border-primary bg-primary/5'
                      : 'border-border hover:bg-muted/40'
                  } ${!isPhase3Installed ? 'opacity-60' : ''}`}
                >
                  <button
                    type="button"
                    disabled={!isPhase3Installed}
                    onClick={() =>
                      handleSelectMode(StockStrategyMode.HYBRID_INDEX)
                    }
                    className={`w-full p-3 pr-9 text-left ${
                      !isPhase3Installed ? 'cursor-not-allowed' : ''
                    }`}
                  >
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-medium text-sm">Stock Index</span>
                      {!isPhase3Installed && (
                        <Badge variant="secondary" className="text-[10px]">
                          Coming soon
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      Keep a balanced 2–5 stock index with keeper/CLI
                      rebalancing.
                    </p>
                  </button>
                  <div className="absolute top-2.5 right-2.5">
                    <InfoTip
                      label="About Stock Index"
                      content="Choose 2 to 5 approved stocks and a target stock-vs-cash split. Authorized keepers or operator CLI rebalance only when weights drift past your threshold."
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Step 2: Selected Basket */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-sm font-medium">
                  Your Stocks ({basketDraft.length}/5)
                </Label>
                <Badge
                  variant={
                    totalWeightBps === 10_000 && hasAllPositiveWeights
                      ? 'default'
                      : 'destructive'
                  }
                  className="text-xs"
                >
                  Total: {formattedTotalWeight}
                </Badge>
              </div>

              {isDividendBuybackMode && (
                <p className="text-xs text-muted-foreground">
                  Dividend Buyback requires dividend-paying stocks — look for the{' '}
                  <span className="font-medium text-foreground">Dividend</span>{' '}
                  badge in the picker below.
                </p>
              )}

              {isDividendBuybackMode && nonDividendBasketItems.length > 0 && (
                <Alert variant="destructive" className="py-2.5">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
                    <span>
                      Non-dividend{' '}
                      {nonDividendBasketItems.length === 1 ? 'stock' : 'stocks'}{' '}
                      in your basket (
                      {nonDividendBasketItems.map((i) => i.symbol).join(', ')})
                      {' '}won&apos;t generate dividends for Dividend Buyback.
                      Remove{' '}
                      {nonDividendBasketItems.length === 1 ? 'it' : 'them'} or
                      switch to Save Stocks.
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs shrink-0"
                      onClick={handleRemoveNonDividendStocks}
                    >
                      Remove non-dividend
                    </Button>
                  </AlertDescription>
                </Alert>
              )}

              {isHybridIndexMode && basketDraft.length < 2 && (
                <p className="text-xs text-destructive">
                  Pick at least 2 approved stocks for a Stock Index.
                </p>
              )}

              {basketDraft.length > 0 &&
                (totalWeightBps !== 10_000 || !hasAllPositiveWeights) && (
                  <p className="text-xs text-destructive">
                    {!hasAllPositiveWeights
                      ? 'Every stock in your basket must have a weight above 0%.'
                      : weightDeltaBps > 0
                        ? `Add ${formattedWeightDelta} more so your basket totals 100%.`
                        : `Reduce by ${formattedWeightDelta} so your basket totals 100%.`}
                  </p>
                )}

              {basketDraft.length === 0 ? (
                <p className="text-xs sm:text-sm text-muted-foreground rounded-lg border border-dashed p-4 text-center">
                  Tap <strong>Add</strong> on any stock below to build your
                  basket.
                </p>
              ) : (
                <div className="space-y-2">
                  {basketDraft.map((item) => (
                    <div
                      key={item.address}
                      className="flex items-center justify-between gap-2.5 rounded-lg border p-2.5"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <StockAvatar
                          iconUrl={item.iconUrl}
                          symbol={item.symbol}
                          name={item.name}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <p className="font-medium text-sm leading-tight">
                              {item.symbol}
                            </p>
                            {isDividendBuybackMode &&
                              (isBasketItemDividendPayer(item) ? (
                                <Badge
                                  variant="secondary"
                                  className="text-[10px] px-1.5 py-0"
                                >
                                  Dividend
                                </Badge>
                              ) : (
                                <Badge
                                  variant="destructive"
                                  className="text-[10px] px-1.5 py-0"
                                >
                                  No dividend
                                </Badge>
                              ))}
                          </div>
                          <p className="text-xs text-muted-foreground truncate">
                            {item.name}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Input
                          type="number"
                          min={1}
                          max={100}
                          value={item.weightPct}
                          onChange={(e) =>
                            handleWeightChange(item.address, e.target.value)
                          }
                          className="w-16 h-8 text-right text-sm px-2"
                        />
                        <span className="text-xs text-muted-foreground">%</span>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          aria-label={`Remove ${item.symbol}`}
                          onClick={() => handleRemoveStock(item.address)}
                        >
                          <Trash2 className="h-4 w-4 text-destructive" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Step 3: Simple Controls */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="fee-to-stock-pct" className="text-sm">
                    Fee share to stocks (0–{maxAllowedFeePct}%)
                  </Label>
                  <InfoTip
                    label="About fee share"
                    content={`Percentage of your ${meToken.symbol} trading fees set aside to buy your chosen stocks.`}
                  />
                </div>
                <Input
                  id="fee-to-stock-pct"
                  type="number"
                  min={0}
                  max={maxAllowedFeePct}
                  step={1}
                  value={feeToStockPct}
                  onChange={(e) => setFeeToStockPct(Number(e.target.value) || 0)}
                />
              </div>

              <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <Label htmlFor="allow-keeper" className="text-sm">
                      {isHybridIndexMode
                        ? 'Allow keeper rebalancing'
                        : 'Auto-invest'}
                    </Label>
                    <InfoTip
                      label={
                        isHybridIndexMode
                          ? 'About keeper rebalancing'
                          : 'About auto-invest'
                      }
                      content={
                        isFacetInstalled && !isHubAssetApprovedForKeeper
                          ? `${
                              isHybridIndexMode
                                ? 'Keeper rebalancing'
                                : 'Auto-invest'
                            } isn't enabled for ${
                              hubAsset?.symbol ?? 'this token'
                            } yet. You can still convert fees manually.`
                          : isHybridIndexMode
                            ? 'Authorizes an opted-in keeper or operator CLI to execute index rebalances within your drift, cooldown, and price-protection limits. Automated background scheduling is not enabled yet.'
                            : 'Lets an automated keeper buy your stocks (and harvest dividends in Dividend Buyback mode) using live price-protection limits so you do not have to run trades yourself.'
                      }
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {isFacetInstalled && !isHubAssetApprovedForKeeper
                      ? `Not available for ${hubAsset?.symbol ?? 'this hub'}`
                      : requiresLegacyBackfillForKeeper
                        ? 'Legacy holdings backfill required before enabling keeper rebalancing.'
                        : isHybridIndexMode
                          ? 'Authorize opted-in keepers or operator CLI to rebalance within your limits.'
                          : 'Buy stocks automatically as fees come in.'}
                  </p>
                </div>
                <Switch
                  id="allow-keeper"
                  checked={effectiveAllowKeeper}
                  disabled={
                    (isFacetInstalled && !isHubAssetApprovedForKeeper) ||
                    requiresLegacyBackfillForKeeper
                  }
                  onCheckedChange={setAllowKeeper}
                />
              </div>
            </div>

            {/* Phase 3: Target Stock vs. Cash Buffer Allocation */}
            {isHybridIndexMode && (
              <div className="rounded-lg border bg-muted/20 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5">
                    <Label htmlFor="target-stock-pct" className="text-sm">
                      Target stock allocation (1–100%)
                    </Label>
                    <InfoTip
                      label="About target stock allocation"
                      content={`Percentage of your vault kept in your stock index; the remaining ${(
                        100 - targetStockPct
                      ).toFixed(0)}% stays as a ${
                        hubAsset?.symbol ?? 'stablecoin'
                      } cash buffer.`}
                    />
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {targetStockPct}% stocks · {(100 - targetStockPct).toFixed(0)}
                    % {hubAsset?.symbol ?? 'USDC'} buffer
                  </span>
                </div>
                <Input
                  id="target-stock-pct"
                  type="number"
                  min={1}
                  max={100}
                  step={5}
                  value={targetStockPct}
                  onChange={(e) =>
                    setTargetStockPct(
                      Math.max(1, Math.min(100, Number(e.target.value) || 80))
                    )
                  }
                />
              </div>
            )}

            {/* Collapsible Advanced Settings */}
            <div>
              <button
                type="button"
                aria-expanded={showAdvancedSettings}
                onClick={() => setShowAdvancedSettings((prev) => !prev)}
                className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>Advanced settings</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${
                    showAdvancedSettings ? 'rotate-180' : ''
                  }`}
                />
              </button>
              {showAdvancedSettings && (
                <div className="pt-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border bg-muted/20 p-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <Label htmlFor="max-slippage-pct" className="text-xs">
                          Max price slippage (0.5–10%)
                        </Label>
                        <InfoTip
                          label="About max slippage"
                          content="Maximum price difference allowed against the Chainlink market price during auto-invest swaps."
                        />
                      </div>
                      <Input
                        id="max-slippage-pct"
                        type="number"
                        min={0.5}
                        max={10}
                        step={0.5}
                        value={maxSlippagePct}
                        onChange={(e) =>
                          setMaxSlippagePct(Number(e.target.value) || 1)
                        }
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <Label htmlFor="stock-beneficiary" className="text-xs">
                          Payout wallet
                        </Label>
                        <InfoTip
                          label="About payout wallet"
                          content="The non-US wallet that receives your stocks when you withdraw. Defaults to your connected creator wallet."
                        />
                      </div>
                      <Input
                        id="stock-beneficiary"
                        placeholder="0x... (your wallet)"
                        value={beneficiaryInput}
                        onChange={(e) => setBeneficiaryInput(e.target.value)}
                      />
                    </div>

                    {isHybridIndexMode && (
                      <>
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-1.5">
                            <Label
                              htmlFor="index-drift-pct"
                              className="text-xs"
                            >
                              Rebalance drift threshold (0.5–50%)
                            </Label>
                            <InfoTip
                              label="About drift threshold"
                              content="Minimum weight drift before auto-invest can rebalance your index."
                            />
                          </div>
                          <Input
                            id="index-drift-pct"
                            type="number"
                            min={0.5}
                            max={50}
                            step={0.5}
                            value={driftThresholdPct}
                            onChange={(e) =>
                              setDriftThresholdPct(
                                Math.max(
                                  0.5,
                                  Math.min(50, Number(e.target.value) || 5)
                                )
                              )
                            }
                          />
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center gap-1.5">
                            <Label
                              htmlFor="index-cooldown-mins"
                              className="text-xs"
                            >
                              Rebalance cooldown (minutes)
                            </Label>
                            <InfoTip
                              label="About rebalance cooldown"
                              content="Minimum wait time between automated keeper rebalances."
                            />
                          </div>
                          <Input
                            id="index-cooldown-mins"
                            type="number"
                            min={1}
                            max={10080}
                            step={15}
                            value={rebalanceCooldownMins}
                            onChange={(e) =>
                              setRebalanceCooldownMins(
                                Math.max(1, Number(e.target.value) || 60)
                              )
                            }
                          />
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Primary Save / Disable Actions */}
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={handleSaveStrategy}
                disabled={!canSubmitStrategy}
                className="flex items-center gap-2"
              >
                {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                {isFacetInstalled
                  ? 'Save Stock Strategy'
                  : 'Awaiting Base Upgrade'}
              </Button>
              {isFacetInstalled && config?.enabled && (
                <Button
                  variant="outline"
                  onClick={disableStrategy}
                  disabled={isSubmitting}
                >
                  Disable
                </Button>
              )}
            </div>

            {/* Stock Catalog with Discovery Filters & Pagination */}
            <div className="border-t pt-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Label className="text-sm font-medium">Browse Stocks</Label>
                  <InfoTip
                    label="About stock catalog"
                    content="Live Coinbase Tokenized Stocks on Base. Filter by category or search by company name, ticker, or industry."
                  />
                </div>
                <Input
                  placeholder="Search stocks or industry (e.g. Tech, GOOGLc)"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full sm:w-72"
                />
              </div>

              {/* Horizontally scrollable category / sector filter pills */}
              {!catalogLoading && !catalogError && catalog.length > 0 && (
                <div className="space-y-2">
                  <div
                    role="tablist"
                    aria-label="Stock categories"
                    className="flex items-center gap-1.5 overflow-x-auto pb-1 -mx-1 px-1"
                  >
                    {availableCategories.map((cat) => {
                      const active = selectedCategory === cat.id;
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setSelectedCategory(cat.id)}
                          className={`px-3 py-1 rounded-full text-xs font-medium whitespace-nowrap border transition-colors shrink-0 ${
                            active
                              ? 'bg-primary text-primary-foreground border-primary'
                              : 'bg-background text-muted-foreground border-border hover:bg-muted/50'
                          }`}
                        >
                          {cat.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Compact Available-now toggle + Sort selector */}
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      {isFacetInstalled && (
                        <button
                          type="button"
                          aria-pressed={availableOnly}
                          onClick={() => setAvailableOnly((prev) => !prev)}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
                            availableOnly
                              ? 'bg-primary/10 text-primary border-primary'
                              : 'bg-background text-muted-foreground border-border hover:bg-muted/50'
                          }`}
                        >
                          Available now
                        </button>
                      )}
                      <span className="text-xs text-muted-foreground">
                        Showing {visibleCatalog.length} of{' '}
                        {fullFilteredCatalog.length}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <Label
                        htmlFor="stock-catalog-sort"
                        className="text-xs text-muted-foreground"
                      >
                        Sort
                      </Label>
                      <select
                        id="stock-catalog-sort"
                        value={sortBy}
                        onChange={(e) =>
                          setSortBy(e.target.value as StockSortOption)
                        }
                        className="h-7 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      >
                        <option value="available-first">Available first</option>
                        <option value="dividends-first">Dividends first</option>
                        <option value="popular">Popular</option>
                        <option value="a-z">A–Z</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}

              {catalogLoading ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground py-4">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading stocks...
                </div>
              ) : catalogError ? (
                <Alert variant="destructive">
                  <AlertDescription>{catalogError}</AlertDescription>
                </Alert>
              ) : visibleCatalog.length === 0 ? (
                <p className="text-xs sm:text-sm text-muted-foreground rounded-lg border border-dashed p-4 text-center">
                  No stocks match your current filters.
                </p>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {visibleCatalog.map((stock) => {
                      const stockKey = stock.contractAddress.toLowerCase();
                      const selected = basketDraft.some(
                        (b) => b.address.toLowerCase() === stockKey
                      );
                      const isApprovedOnchain =
                        !isFacetInstalled || approvedStockSet.has(stockKey);
                      const paysDiv = stockPaysDividend(stock);
                      return (
                        <div
                          key={stock.contractAddress}
                          className={`flex items-center justify-between gap-2.5 rounded-lg border p-2.5 text-sm ${
                            isDividendBuybackMode && paysDiv
                              ? 'border-primary/40 bg-primary/5'
                              : ''
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <StockAvatar
                              iconUrl={stock.iconUrl}
                              symbol={stock.symbol}
                              name={stock.name}
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <p className="font-semibold text-sm leading-tight">
                                  {stock.symbol}
                                </p>
                                {isFacetInstalled && (
                                  <Badge
                                    variant={
                                      isApprovedOnchain ? 'default' : 'outline'
                                    }
                                    className="text-[10px] px-1.5 py-0"
                                  >
                                    {isApprovedOnchain ? 'Approved' : 'Soon'}
                                  </Badge>
                                )}
                                {paysDiv ? (
                                  <DividendBadgeTip
                                    observed={hasObservedDistribution(
                                      stock.multiplier
                                    )}
                                    multiplier={stock.multiplier}
                                  />
                                ) : isDividendBuybackMode ? (
                                  <Badge
                                    variant="outline"
                                    className="text-[10px] px-1.5 py-0 text-muted-foreground"
                                  >
                                    No dividend
                                  </Badge>
                                ) : null}
                              </div>
                              <p className="text-xs text-muted-foreground line-clamp-2 break-words leading-snug">
                                {stock.name}
                              </p>
                            </div>
                          </div>
                          <Button
                            size="sm"
                            className="shrink-0 h-8 px-2.5"
                            variant={selected ? 'secondary' : 'outline'}
                            disabled={
                              selected ||
                              basketDraft.length >= 5 ||
                              !isApprovedOnchain
                            }
                            onClick={() =>
                              handleAddStock(
                                stock.contractAddress,
                                stock.symbol,
                                stock.name,
                                stock.iconUrl
                              )
                            }
                          >
                            {selected ? (
                              'Added'
                            ) : !isApprovedOnchain ? (
                              'Soon'
                            ) : (
                              <>
                                <Plus className="h-3.5 w-3.5 mr-1" />
                                Add
                              </>
                            )}
                          </Button>
                        </div>
                      );
                    })}
                  </div>

                  {visibleCatalog.length < fullFilteredCatalog.length && (
                    <div className="flex justify-center">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setVisibleCatalogCount((prev) => prev + 12)
                        }
                      >
                        Show more ({fullFilteredCatalog.length - visibleCatalog.length}{' '}
                        remaining)
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </CardContent>
        </Card>
        )}

        {/* Collapsible Asset Recovery */}
        {isFacetInstalled && (
          <Card>
            <div className="flex items-center justify-between p-4 sm:p-5">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  aria-expanded={showRecoverySection}
                  onClick={() => setShowRecoverySection((prev) => !prev)}
                  className="flex items-center gap-2 font-semibold text-sm text-left hover:underline"
                >
                  <span>Recover Unlisted Tokens</span>
                </button>
                <InfoTip
                  label="About token recovery"
                  content="Withdraw any stock or token held in your vault that isn't shown above. Only your token's owner wallet can withdraw."
                />
              </div>
              <button
                type="button"
                aria-label="Toggle token recovery"
                aria-expanded={showRecoverySection}
                onClick={() => setShowRecoverySection((prev) => !prev)}
                className="p-1 text-muted-foreground hover:text-foreground"
              >
                <ChevronDown
                  className={`h-4 w-4 shrink-0 transition-transform ${
                    showRecoverySection ? 'rotate-180' : ''
                  }`}
                />
              </button>
            </div>

            {showRecoverySection && (
              <CardContent className="pt-0 space-y-3">
                  <p className="text-xs text-muted-foreground">
                    Paste a token contract address to check for leftover stocks
                    or fees in your vault.
                  </p>

                  <div className="flex flex-col sm:flex-row gap-2">
                    <Input
                      placeholder="Paste token address (0x...)"
                      value={customAssetInput}
                      onChange={(e) =>
                        handleCustomAssetInputChange(e.target.value)
                      }
                    />
                    <Button
                      variant="outline"
                      className="shrink-0"
                      disabled={
                        !isAddress(customAssetInput.trim()) ||
                        isLookingUpCustom ||
                        isSubmitting
                      }
                      onClick={() => handleLookupCustomAsset()}
                    >
                      {isLookingUpCustom ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        'Check Balance'
                      )}
                    </Button>
                  </div>

                  {/* Opt-in recipient override (defaults safely to configured payout wallet) */}
                  <div className="space-y-2 pt-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Label
                          htmlFor="use-custom-recovery-recipient"
                          className="text-xs text-muted-foreground"
                        >
                          Send to a different wallet
                        </Label>
                        <InfoTip
                          label="About custom withdrawal wallet"
                          content="Optional escape hatch if your default payout wallet is blocked. Only your MeToken owner wallet can authorize withdrawals."
                        />
                      </div>
                      <Switch
                        id="use-custom-recovery-recipient"
                        checked={useCustomRecoveryRecipient}
                        onCheckedChange={(checked) => {
                          setUseCustomRecoveryRecipient(checked);
                          if (!checked) setRecoveryRecipientInput('');
                        }}
                      />
                    </div>

                    {useCustomRecoveryRecipient && (
                      <div className="space-y-1">
                        <Input
                          id="recovery-recipient"
                          placeholder="0x... recipient wallet address"
                          value={recoveryRecipientInput}
                          onChange={(e) =>
                            setRecoveryRecipientInput(e.target.value)
                          }
                        />
                        {!isRecoveryRecipientValid && (
                          <p className="text-xs text-destructive">
                            Enter a valid non-zero 0x wallet address.
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  {customLookupError && (
                    <Alert variant="destructive">
                      <AlertDescription>{customLookupError}</AlertDescription>
                    </Alert>
                  )}

                  {recoveryResultsFresh &&
                    customStockResult &&
                    customStockResult.rawBalance > BigInt(0) && (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-lg border p-3 text-sm">
                        <div className="space-y-0.5 min-w-0">
                          <p className="font-medium">
                            Stock: {customStockResult.stock.slice(0, 10)}...
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {Number(
                              formatUnits(
                                customStockResult.scaledBalance,
                                customStockResult.stockDecimals ?? 8
                              )
                            ).toFixed(4)}{' '}
                            shares · Cost:{' '}
                            {Number(
                              formatUnits(
                                customStockResult.costBasis,
                                customStockResult.costBasisDecimals
                              )
                            ).toFixed(2)}{' '}
                            {customStockResult.costBasisSymbol}
                          </p>
                          <p className="text-xs text-muted-foreground break-all">
                            Destination:{' '}
                            <span className="font-mono">
                              {effectiveRecoveryDestination ??
                                (useCustomRecoveryRecipient
                                  ? 'Enter a valid wallet above'
                                  : 'Unavailable — enable a custom wallet or refresh')}
                            </span>
                          </p>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          className="shrink-0"
                          disabled={isSubmitting || !canSubmitRecoveryWithdrawal}
                          onClick={() =>
                            handleRecoverStock(
                              customStockResult.stock,
                              customStockResult.rawBalance
                            )
                          }
                        >
                          Withdraw Stock
                        </Button>
                      </div>
                    )}

                  {recoveryResultsFresh &&
                    customFeeResult &&
                    customFeeResult.amount > BigInt(0) && (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-lg border p-3 text-sm">
                        <div className="space-y-0.5 min-w-0">
                          <p className="font-medium">
                            Pending Fees:{' '}
                            {Number(
                              formatUnits(
                                customFeeResult.amount,
                                customFeeResult.decimals
                              )
                            ).toFixed(2)}{' '}
                            {customFeeResult.symbol}
                          </p>
                          <p className="text-xs text-muted-foreground truncate">
                            {customFeeResult.asset}
                          </p>
                          <p className="text-xs text-muted-foreground break-all">
                            Destination:{' '}
                            <span className="font-mono">
                              {effectiveRecoveryDestination ??
                                (useCustomRecoveryRecipient
                                  ? 'Enter a valid wallet above'
                                  : 'Unavailable — enable a custom wallet or refresh')}
                            </span>
                          </p>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          className="shrink-0"
                          disabled={isSubmitting || !canSubmitRecoveryWithdrawal}
                          onClick={() =>
                            handleRecoverPendingFees(
                              customFeeResult.asset,
                              customFeeResult.amount
                            )
                          }
                        >
                          Withdraw Pending Fees
                        </Button>
                      </div>
                    )}

                  {recoveryResultsFresh &&
                    customStockResult &&
                    customStockResult.rawBalance === BigInt(0) &&
                    customFeeResult &&
                    customFeeResult.amount === BigInt(0) && (
                      <p className="text-xs text-muted-foreground">
                        No vault balance or pending fees found for this address.
                      </p>
                    )}
              </CardContent>
            )}
          </Card>
        )}
      </div>
    </TooltipProvider>
  );
}
