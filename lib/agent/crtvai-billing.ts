import "server-only";
import {
  erc20Abi,
  getAddress,
  isAddress,
  parseAbiItem,
  parseEventLogs,
  zeroAddress,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { base } from "viem/chains";
import { NextResponse } from "next/server";
import { CREATIVE_TREASURY_ADDRESS } from "@/lib/payments/x402-config";
import { supabaseService } from "@/lib/sdk/supabase/service";
import { fallbackPublicClient, publicClient } from "@/lib/viem";
import { serverLogger } from "@/lib/utils/logger";
import {
  BASE_USDC_ADDRESS,
  CREATIVE_TV_AGENT_CHECKOUT_ENDPOINT,
  CREATIVE_TV_FREE_STARTER_TURNS,
  CREATIVE_TV_TURN_PRICE_USD,
  CREATIVE_TV_TURN_PRICE_USDC_UNITS,
  CRTVAI_CURVE_ABI,
  CRTVAI_TOKEN_ADDRESS,
  CRTVAI_TOPUP_USDC_UNITS,
  METOKENS_DIAMOND_ADDRESS,
  METOKENS_USDC_HUB_ID,
  METOKENS_VAULT_ADDRESS,
  MOCK_CRTVAI_BALANCE,
  MOCK_CRTVAI_ORDER_AMOUNT,
  MOCK_CRTVAI_TX_PREFIX,
  isAgentTopUpEnabled,
  type AgentEntitlement,
  type AgentPaymentEnv,
  type CrtvaiQuote,
} from "./crtvai-config";

export type AgentRouteName = "creative-guide" | "creative-tv";
export type AgentBillingMode = "internal" | "mainnet";

export const AGENT_TURN_LEASE_SECONDS = 120;
export const AGENT_TURN_EXECUTION_BUDGET_MS = 90_000;
export const AGENT_TURN_RENEW_INTERVAL_MS = 45_000;
export const AGENT_TURN_RENEW_EXTEND_SECONDS = 90;
export const AGENT_HERMES_PRIMARY_BUDGET_MS = 55_000;

const ORDER_EXPIRY_GRACE_SECONDS = 825;
const RECONCILE_MAX_BLOCK_SPAN = 1_000n;
const ERC20_TRANSFER_EVENT = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)",
);

export type CrtvaiOrderRow = {
  id: string;
  wallet_address: string;
  treasury: string;
  amount: string;
  start_block: number | string;
  expires: number | string;
  tx_log_key: string | null;
  spent?: boolean;
};

type ReserveTurnRow = {
  granted: boolean;
  source: "member" | "free" | "credit" | "none";
  remaining_free: number;
  available_credits: number;
  turn_id: string | null;
  order_id: string | null;
  lease_id: string | null;
};

type EntitlementRow = {
  remaining_free: number;
  available_credits: number;
  is_member: boolean;
};

export type FinalizeOutcome = {
  finalized: boolean;
  reason?: "rpc_error" | "rejected";
};

export type TurnExecutionContext = {
  turnId: string;
  signal: AbortSignal;
  deadlineMs: number;
  remainingBudgetMs: () => number;
  deferFinalize: (
    response: Response,
    options?: {
      onStreamOutcome?: (succeeded: boolean, finalized: boolean) => void;
    },
  ) => Response;
};

export type ReconcileOrderResult =
  | {
      status: "verified";
      verified: true;
      alreadyVerified?: boolean;
      transactionHash?: string;
    }
  | {
      status: "pending" | "expired_unpaid";
      verified: false;
      expiresAt: number;
    }
  | {
      status: "not_found";
      verified: false;
      error: string;
    };

export type ClaimSubmissionResult = {
  claimed: boolean;
  activeOrderId: string | null;
  activeState: string;
  submissionToken: string | null;
  reason: string;
};

export class AgentBillingError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public activeOrderId?: string | null,
  ) {
    super(message);
    this.name = "AgentBillingError";
  }
}

export class AgentBillingUnavailableError extends AgentBillingError {
  constructor(message = "AI billing service unavailable") {
    super(503, message, "BILLING_UNAVAILABLE");
    this.name = "AgentBillingUnavailableError";
  }
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const WALLET_RE = /^0x[0-9a-fA-F]{40}$/;

function normalizeWallet(walletAddress: string): string {
  const normalized = walletAddress.trim().toLowerCase();
  if (!WALLET_RE.test(normalized)) {
    throw new AgentBillingError(400, "Malformed wallet address", "INVALID_WALLET");
  }
  return normalized;
}

/**
 * Mainnet CRTVAI billing defaults to `"internal"` until explicitly promoted via
 * `CREATIVE_TV_AGENT_BILLING_MODE=mainnet` after staging/migration gates pass.
 */
export function getAgentBillingMode(): AgentBillingMode {
  const raw = process.env.CREATIVE_TV_AGENT_BILLING_MODE?.trim().toLowerCase();
  return raw === "mainnet" ? "mainnet" : "internal";
}

export function getAgentPaymentEnv(): AgentPaymentEnv {
  // Hard block: mock payments can NEVER activate on Vercel Production or public mainnet billing mode.
  if (process.env.VERCEL_ENV === "production") return "mainnet";
  if (getAgentBillingMode() !== "internal") return "mainnet";
  return process.env.CREATIVE_TV_AGENT_PAYMENT_ENV?.trim().toLowerCase() === "mock"
    ? "mock"
    : "mainnet";
}

export function isAgentMockPaymentMode(): boolean {
  return getAgentPaymentEnv() === "mock";
}

export function isInternalAgentBillingWallet(walletAddress: string): boolean {
  const normalized = walletAddress.trim().toLowerCase();
  if (!WALLET_RE.test(normalized)) return false;
  const raw = process.env.CREATIVE_TV_AGENT_INTERNAL_WALLETS ?? "";
  const allowlist = raw
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => WALLET_RE.test(entry));
  return allowlist.includes(normalized);
}

export function isAgentBillingAllowedForWallet(walletAddress: string): boolean {
  return (
    getAgentBillingMode() === "mainnet" ||
    isInternalAgentBillingWallet(walletAddress)
  );
}

export function agentBillingInternalOnlyResponse(): NextResponse {
  return NextResponse.json(
    {
      error:
        "Creative TV CRTVAI billing is currently in internal testing. Free FAQs and upload help remain available.",
      code: "CRTVAI_BILLING_INTERNAL_ONLY",
      billingMode: getAgentBillingMode(),
    },
    { status: 503 },
  );
}

export function getAgentCrtvaiTreasury(): Address {
  const raw =
    process.env.CREATIVE_TV_CRTVAI_TREASURY?.trim() ||
    CREATIVE_TREASURY_ADDRESS;
  if (!raw || !isAddress(raw) || raw.toLowerCase() === zeroAddress) {
    throw new AgentBillingUnavailableError(
      "CRTVAI treasury address is not configured",
    );
  }
  return getAddress(raw);
}

/**
 * Pure matcher enforcing strict payment-binding invariants:
 *  - succeeded receipt strictly after quote start_block
 *  - block timestamp within quote expiry grace window (+825s)
 *  - sender is the verified wallet (never treasury self-transfer)
 *  - exact CRTVAI token, treasury recipient, and quoted amount
 */
export function findMatchingCrtvaiPaymentLog(
  order: Pick<CrtvaiOrderRow, "treasury" | "amount" | "start_block" | "expires">,
  payer: Address,
  receipt: Pick<TransactionReceipt, "logs" | "status" | "blockNumber">,
  blockTimestamp: number,
) {
  if (
    receipt.status !== "success" ||
    receipt.blockNumber <= BigInt(order.start_block) ||
    blockTimestamp > Number(order.expires) + ORDER_EXPIRY_GRACE_SECONDS ||
    payer.toLowerCase() === order.treasury.toLowerCase()
  ) {
    return undefined;
  }

  return parseEventLogs({
    abi: erc20Abi,
    eventName: "Transfer",
    logs: receipt.logs,
  }).find(
    (log) =>
      log.address.toLowerCase() === CRTVAI_TOKEN_ADDRESS &&
      log.args.from.toLowerCase() === payer.toLowerCase() &&
      log.args.to.toLowerCase() === order.treasury.toLowerCase() &&
      log.args.value === BigInt(order.amount),
  );
}

function getSupabase() {
  if (!supabaseService) {
    throw new AgentBillingUnavailableError();
  }
  return supabaseService;
}

export async function getWalletAgentEntitlement(
  walletAddress: string,
): Promise<AgentEntitlement> {
  const wallet = normalizeWallet(walletAddress);
  const supabase = getSupabase();

  const { data, error } = await supabase.rpc(
    "get_creative_tv_agent_entitlement",
    {
      p_wallet_address: wallet,
      p_free_limit: CREATIVE_TV_FREE_STARTER_TURNS,
    },
  );

  if (error) {
    serverLogger.error("[crtvai-billing] entitlement RPC failed", error);
    throw new AgentBillingUnavailableError();
  }

  const row = (Array.isArray(data) ? data[0] : data) as EntitlementRow | undefined;
  return {
    remainingFree: Number(row?.remaining_free ?? CREATIVE_TV_FREE_STARTER_TURNS),
    availableCredits: Number(row?.available_credits ?? 0),
    isMember: Boolean(row?.is_member),
  };
}

async function readQuoteChainSnapshot(payer: Address) {
  const readFrom = async (client: typeof publicClient) => {
    const chainId = await client.getChainId();
    if (chainId !== base.id) {
      throw new AgentBillingUnavailableError("Base mainnet RPC required");
    }

    const block = await client.getBlock();
    if (Math.abs(Date.now() / 1000 - Number(block.timestamp)) > 30) {
      throw new AgentBillingUnavailableError("Base RPC block is stale");
    }

    const mintCall = (deposit: bigint) =>
      ({
        address: METOKENS_DIAMOND_ADDRESS,
        abi: CRTVAI_CURVE_ABI,
        functionName: "calculateMeTokensMinted",
        args: [CRTVAI_TOKEN_ADDRESS, deposit],
      }) as const;

    const balanceCall = (tokenAddress: Address) =>
      ({
        address: tokenAddress,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [payer],
      }) as const;

    const [amount, balance, usdcBalance, mintEstimate, hub] =
      await client.multicall({
        allowFailure: false,
        contracts: [
          mintCall(CREATIVE_TV_TURN_PRICE_USDC_UNITS),
          balanceCall(CRTVAI_TOKEN_ADDRESS),
          balanceCall(BASE_USDC_ADDRESS),
          mintCall(CRTVAI_TOPUP_USDC_UNITS),
          {
            address: METOKENS_DIAMOND_ADDRESS,
            abi: CRTVAI_CURVE_ABI,
            functionName: "getHubInfo",
            args: [METOKENS_USDC_HUB_ID],
          },
        ],
      });

    return { block, amount, balance, usdcBalance, mintEstimate, hub };
  };

  try {
    return await readFrom(publicClient);
  } catch (err) {
    if (err instanceof AgentBillingError) throw err;
    serverLogger.warn("[crtvai-billing] primary RPC failed for quote; trying fallback");
    return await readFrom(fallbackPublicClient);
  }
}

export async function claimCrtvaiOrderSubmission(
  verifiedWallet: string,
  orderId: string,
): Promise<ClaimSubmissionResult> {
  const wallet = normalizeWallet(verifiedWallet);
  if (!UUID_RE.test(orderId)) {
    return {
      claimed: false,
      activeOrderId: null,
      activeState: "not_found",
      submissionToken: null,
      reason: "order_not_found",
    };
  }

  const supabase = getSupabase();
  const { data, error } = await supabase.rpc(
    "claim_creative_tv_agent_order_submission",
    {
      p_wallet_address: wallet,
      p_order_id: orderId,
    },
  );

  if (error) {
    serverLogger.error("[crtvai-billing] claim order submission RPC failed", error);
    throw new AgentBillingUnavailableError();
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | {
        claimed: boolean;
        active_order_id: string | null;
        active_state: string;
        submission_token: string | null;
        reason: string;
      }
    | undefined;

  return {
    claimed: Boolean(row?.claimed),
    activeOrderId: row?.active_order_id ?? null,
    activeState: row?.active_state ?? "unknown",
    submissionToken: row?.submission_token ?? null,
    reason: row?.reason ?? "unknown",
  };
}

export async function releaseCrtvaiOrderSubmission(
  verifiedWallet: string,
  orderId: string,
  submissionToken: string,
): Promise<boolean> {
  const wallet = normalizeWallet(verifiedWallet);
  if (!UUID_RE.test(orderId) || !UUID_RE.test(submissionToken)) {
    return false;
  }

  const supabase = getSupabase();
  const { data, error } = await supabase.rpc(
    "release_creative_tv_agent_order_submission",
    {
      p_wallet_address: wallet,
      p_order_id: orderId,
      p_submission_token: submissionToken,
    },
  );

  if (error) {
    serverLogger.error("[crtvai-billing] release order submission RPC failed", error);
    return false;
  }

  return data === true;
}

export async function createCrtvaiOrderQuote(
  verifiedWallet: string,
): Promise<CrtvaiQuote> {
  const wallet = normalizeWallet(verifiedWallet);
  const payer = getAddress(wallet);
  const treasury = getAgentCrtvaiTreasury();

  if (payer.toLowerCase() === treasury.toLowerCase()) {
    throw new AgentBillingError(
      400,
      "Treasury wallet cannot purchase AI turns",
      "INVALID_PAYER",
    );
  }

  const supabase = getSupabase();
  const nowEpoch = Math.floor(Date.now() / 1000);
  const { data: activeOrder } = await supabase
    .from("creative_tv_agent_orders")
    .select("id")
    .eq("wallet_address", wallet)
    .eq("submission_state", "submitting")
    .is("tx_log_key", null)
    .gt("expires", nowEpoch - ORDER_EXPIRY_GRACE_SECONDS)
    .maybeSingle();

  if (activeOrder?.id) {
    throw new AgentBillingError(
      409,
      "A CRTVAI payment is already in progress for your wallet. Resume verification instead of requesting a new quote.",
      "SUBMISSION_IN_PROGRESS",
      String(activeOrder.id),
    );
  }

  if (isAgentMockPaymentMode()) {
    const id = crypto.randomUUID();
    const expires = nowEpoch + 75;
    const { error } = await supabase.from("creative_tv_agent_orders").insert({
      id,
      wallet_address: wallet,
      treasury: treasury.toLowerCase(),
      amount: MOCK_CRTVAI_ORDER_AMOUNT,
      start_block: 1,
      expires,
    });

    if (error) {
      serverLogger.error("[crtvai-billing] failed to insert mock order quote", error);
      throw new AgentBillingUnavailableError();
    }

    return {
      id,
      payer,
      treasury,
      amount: MOCK_CRTVAI_ORDER_AMOUNT,
      balance: MOCK_CRTVAI_BALANCE,
      usdcBalance: "0",
      mintEstimate: "0",
      expires,
      priceUsd: CREATIVE_TV_TURN_PRICE_USD,
      tokenAddress: CRTVAI_TOKEN_ADDRESS,
      tokenSymbol: "CRTVAI",
      paymentMode: "mock",
      topUpEnabled: false,
    };
  }

  const { block, amount, balance, usdcBalance, mintEstimate, hub } =
    await readQuoteChainSnapshot(payer);

  if (
    !hub.active ||
    hub.vault.toLowerCase() !== METOKENS_VAULT_ADDRESS ||
    hub.asset.toLowerCase() !== BASE_USDC_ADDRESS
  ) {
    throw new AgentBillingUnavailableError("MeTokens USDC hub configuration mismatch");
  }

  if (amount <= 0n || mintEstimate <= 0n) {
    throw new AgentBillingUnavailableError("Invalid CRTVAI bonding curve quote");
  }

  const id = crypto.randomUUID();
  const expires = Number(block.timestamp) + 75;
  const startBlock = Number(block.number);

  const { error } = await supabase.from("creative_tv_agent_orders").insert({
    id,
    wallet_address: wallet,
    treasury: treasury.toLowerCase(),
    amount: amount.toString(),
    start_block: startBlock,
    expires,
  });

  if (error) {
    serverLogger.error("[crtvai-billing] failed to insert order quote", error);
    throw new AgentBillingUnavailableError();
  }

  return {
    id,
    payer,
    treasury,
    amount: amount.toString(),
    balance: balance.toString(),
    usdcBalance: usdcBalance.toString(),
    mintEstimate: mintEstimate.toString(),
    expires,
    priceUsd: CREATIVE_TV_TURN_PRICE_USD,
    tokenAddress: CRTVAI_TOKEN_ADDRESS,
    tokenSymbol: "CRTVAI",
    paymentMode: "mainnet",
    topUpEnabled: isAgentTopUpEnabled(),
  };
}

async function fetchReceiptAndBlock(hash: Hex) {
  const fetchFrom = async (client: typeof publicClient) => {
    const receipt = await client.waitForTransactionReceipt({
      hash,
      confirmations: 2,
      timeout: 20_000,
    });
    const block = await client.getBlock({ blockNumber: receipt.blockNumber });
    return { receipt, block };
  };

  try {
    return await fetchFrom(publicClient);
  } catch {
    serverLogger.warn("[crtvai-billing] primary RPC receipt fetch failed; trying fallback");
    return await fetchFrom(fallbackPublicClient);
  }
}

export async function verifyCrtvaiOrderPayment(
  verifiedWallet: string,
  proof: { orderId: string; transactionHash: string },
): Promise<{
  verified: boolean;
  alreadyVerified?: boolean;
  error?: string;
}> {
  const wallet = normalizeWallet(verifiedWallet);
  if (!UUID_RE.test(proof.orderId) || !TX_HASH_RE.test(proof.transactionHash)) {
    return { verified: false, error: "Malformed order ID or transaction hash" };
  }

  const supabase = getSupabase();
  const { data: order, error: fetchError } = await supabase
    .from("creative_tv_agent_orders")
    .select("id, wallet_address, treasury, amount, start_block, expires, tx_log_key, spent")
    .eq("id", proof.orderId)
    .eq("wallet_address", wallet)
    .maybeSingle();

  if (fetchError) {
    serverLogger.error("[crtvai-billing] order lookup failed", fetchError);
    throw new AgentBillingUnavailableError();
  }

  if (!order) {
    return { verified: false, error: "Order not found for authenticated wallet" };
  }

  const typedOrder = order as CrtvaiOrderRow;
  const normalizedHash = proof.transactionHash.toLowerCase() as Hex;

  if (typedOrder.tx_log_key) {
    return {
      verified: typedOrder.tx_log_key.startsWith(`${normalizedHash}:`),
      alreadyVerified: true,
    };
  }

  const payer = getAddress(wallet);
  let txLogKey: string;

  if (isAgentMockPaymentMode()) {
    if (!normalizedHash.startsWith(MOCK_CRTVAI_TX_PREFIX)) {
      return {
        verified: false,
        error: `Mock payment mode requires a receipt hash starting with ${MOCK_CRTVAI_TX_PREFIX}`,
      };
    }
    if (
      payer.toLowerCase() === typedOrder.treasury.toLowerCase() ||
      Math.floor(Date.now() / 1000) > Number(typedOrder.expires) + ORDER_EXPIRY_GRACE_SECONDS
    ) {
      return {
        verified: false,
        error: "Mock payment quote expired or payer matches treasury",
      };
    }
    txLogKey = `${normalizedHash}:0`;
  } else {
    const { receipt, block } = await fetchReceiptAndBlock(normalizedHash);
    if (block.hash !== receipt.blockHash) {
      return { verified: false, error: "Block confirmation mismatch; please retry" };
    }

    const matchingLog = findMatchingCrtvaiPaymentLog(
      typedOrder,
      payer,
      receipt,
      Number(block.timestamp),
    );

    if (!matchingLog || matchingLog.logIndex == null) {
      return {
        verified: false,
        error: "No matching exact CRTVAI transfer from your wallet to the treasury was found",
      };
    }

    txLogKey = `${normalizedHash}:${matchingLog.logIndex}`;
  }

  const { data: updated, error: updateError } = await supabase
    .from("creative_tv_agent_orders")
    .update({
      tx_log_key: txLogKey,
      submission_state: "verified",
      submission_token: null,
      submission_lease_until: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", typedOrder.id)
    .eq("wallet_address", wallet)
    .is("tx_log_key", null)
    .select("id");

  if (updateError) {
    if (updateError.code === "23505") {
      return {
        verified: false,
        error: "Transaction transfer already redeemed for another order",
      };
    }
    serverLogger.error("[crtvai-billing] failed to record verified payment", updateError);
    throw new AgentBillingUnavailableError();
  }

  if (!Array.isArray(updated) || updated.length !== 1) {
    return { verified: false, error: "Order was already updated" };
  }

  return { verified: true };
}

/**
 * Reconciles an uncertain order submission (where the client lost the response
 * before persisting a `uoHash` or `transactionHash`) by scanning Base CRTVAI
 * Transfer logs strictly for that wallet, treasury, amount, and block window.
 */
export async function reconcileCrtvaiOrderPayment(
  verifiedWallet: string,
  orderId: string,
): Promise<ReconcileOrderResult> {
  const wallet = normalizeWallet(verifiedWallet);
  if (!UUID_RE.test(orderId)) {
    return { status: "not_found", verified: false, error: "Malformed order ID" };
  }

  const supabase = getSupabase();
  const { data: order, error: fetchError } = await supabase
    .from("creative_tv_agent_orders")
    .select("id, wallet_address, treasury, amount, start_block, expires, tx_log_key, spent")
    .eq("id", orderId)
    .eq("wallet_address", wallet)
    .maybeSingle();

  if (fetchError) {
    serverLogger.error("[crtvai-billing] reconcile order lookup failed", fetchError);
    throw new AgentBillingUnavailableError();
  }

  if (!order) {
    return {
      status: "not_found",
      verified: false,
      error: "Order not found for authenticated wallet",
    };
  }

  const typedOrder = order as CrtvaiOrderRow;
  if (typedOrder.tx_log_key) {
    return {
      status: "verified",
      verified: true,
      alreadyVerified: true,
      transactionHash: typedOrder.tx_log_key.split(":")[0],
    };
  }

  if (isAgentMockPaymentMode()) {
    const expiresAt = Number(typedOrder.expires) + ORDER_EXPIRY_GRACE_SECONDS;
    if (Math.floor(Date.now() / 1000) <= expiresAt) {
      return { status: "pending", verified: false, expiresAt };
    }
    await supabase
      .from("creative_tv_agent_orders")
      .update({
        submission_state: "expired",
        submission_token: null,
        submission_lease_until: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", typedOrder.id)
      .eq("wallet_address", wallet)
      .is("tx_log_key", null);
    return { status: "expired_unpaid", verified: false, expiresAt };
  }

  const readLogs = async (client: typeof publicClient) => {
    const currentBlock = await client.getBlock();
    const fromBlock = BigInt(typedOrder.start_block) + 1n;
    if (currentBlock.number < fromBlock) {
      return { currentBlock, logs: [] };
    }
    const maxToBlock = fromBlock + RECONCILE_MAX_BLOCK_SPAN;
    const toBlock =
      currentBlock.number < maxToBlock ? currentBlock.number : maxToBlock;

    const logs = await client.getLogs({
      address: CRTVAI_TOKEN_ADDRESS,
      event: ERC20_TRANSFER_EVENT,
      args: {
        from: getAddress(wallet),
        to: getAddress(typedOrder.treasury),
      },
      fromBlock,
      toBlock,
    });
    return { currentBlock, logs };
  };

  let currentBlock: Awaited<ReturnType<typeof publicClient.getBlock>>;
  let logs: Awaited<ReturnType<typeof readLogs>>["logs"];
  try {
    ({ currentBlock, logs } = await readLogs(publicClient));
  } catch {
    serverLogger.warn("[crtvai-billing] primary RPC reconcile failed; trying fallback");
    ({ currentBlock, logs } = await readLogs(fallbackPublicClient));
  }

  const expectedAmount = BigInt(typedOrder.amount);
  for (const log of logs) {
    if (log.args.value !== expectedAmount || !log.transactionHash) continue;
    const verification = await verifyCrtvaiOrderPayment(wallet, {
      orderId: typedOrder.id,
      transactionHash: log.transactionHash,
    });
    if (verification.verified) {
      return {
        status: "verified",
        verified: true,
        alreadyVerified: verification.alreadyVerified,
        transactionHash: log.transactionHash.toLowerCase(),
      };
    }
  }

  const expiresAt = Number(typedOrder.expires) + ORDER_EXPIRY_GRACE_SECONDS;
  if (Number(currentBlock.timestamp) <= expiresAt) {
    return { status: "pending", verified: false, expiresAt };
  }

  await supabase
    .from("creative_tv_agent_orders")
    .update({
      submission_state: "expired",
      submission_token: null,
      submission_lease_until: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", typedOrder.id)
    .eq("wallet_address", wallet)
    .is("tx_log_key", null);

  return { status: "expired_unpaid", verified: false, expiresAt };
}

function attachEntitlementHeaders(
  response: Response,
  remainingFree: number,
  availableCredits: number,
  turnId?: string | null,
  finalizeStatus?: "finalized" | "unverified",
): Response {
  const apply = (headers: Headers) => {
    headers.set("X-AI-Remaining", String(Math.max(0, remainingFree)));
    headers.set("X-AI-Credits", String(Math.max(0, availableCredits)));
    if (turnId) headers.set("X-AI-Turn-Id", turnId);
    if (finalizeStatus) headers.set("X-AI-Finalize-Status", finalizeStatus);
  };

  try {
    apply(response.headers);
    return response;
  } catch {
    const headers = new Headers(response.headers);
    apply(headers);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
}

export function crtvaiPaymentRequiredResponse(
  remainingFree = 0,
  availableCredits = 0,
): NextResponse {
  return NextResponse.json(
    {
      error:
        "Free starter AI turns used. Purchase 1 CRTVAI turn ($0.05 equivalent) to continue.",
      code: "CRTVAI_PAYMENT_REQUIRED",
      tokenSymbol: "CRTVAI",
      tokenAddress: CRTVAI_TOKEN_ADDRESS,
      priceUsd: CREATIVE_TV_TURN_PRICE_USD,
      checkoutEndpoint: CREATIVE_TV_AGENT_CHECKOUT_ENDPOINT,
      remainingFree: Math.max(0, remainingFree),
      availableCredits: Math.max(0, availableCredits),
    },
    {
      status: 402,
      headers: {
        "X-AI-Remaining": String(Math.max(0, remainingFree)),
        "X-AI-Credits": String(Math.max(0, availableCredits)),
      },
    },
  );
}

function inspectDataStreamLine(
  line: string,
  state: { sawTextChunk: boolean; sawErrorFrame: boolean },
) {
  if (!line) return;
  if (line.startsWith("3:")) {
    state.sawErrorFrame = true;
    return;
  }
  if (line.startsWith("0:")) {
    try {
      const parsed = JSON.parse(line.slice(2));
      if (typeof parsed === "string" && parsed.length > 0) {
        state.sawTextChunk = true;
      }
    } catch {
      // Ignore malformed/partial text frames — never mark success from bad JSON.
    }
  }
}

/**
 * Wraps a Vercel AI SDK v4 data-stream HTTP 200 Response so the billing turn is
 * ONLY finalized AFTER the stream actually terminates cleanly.
 *
 * Finalizes `false` when:
 *  - an AI SDK `3:` error frame appears inside the HTTP 200 stream
 *  - the stream emits no non-empty `0:` text content before EOF
 *  - the underlying reader throws mid-stream
 *  - the shared deadline/lease-loss `signal` aborts
 *  - the consumer cancels/disconnects before EOF
 */
export function wrapMonitoredDataStreamResponse(
  response: Response,
  finalize: (succeeded: boolean) => Promise<FinalizeOutcome | void>,
  options?: { signal?: AbortSignal },
): Response {
  if (!response.ok || !response.body) {
    void finalize(false);
    return response;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const state = { sawTextChunk: false, sawErrorFrame: false };
  let buffer = "";
  let settled = false;
  let activeController: ReadableStreamDefaultController<Uint8Array> | null = null;

  const cleanupAbort = () => {
    if (options?.signal) {
      options.signal.removeEventListener("abort", onAbort);
    }
  };

  const finishOnce = async (succeeded: boolean) => {
    if (settled) return;
    settled = true;
    cleanupAbort();
    await finalize(succeeded);
  };

  const onAbort = () => {
    const abortErr =
      options?.signal?.reason instanceof Error
        ? options.signal.reason
        : new Error("Agent turn aborted");
    // Mark settled/failed synchronously BEFORE awaiting reader.cancel() so a
    // racing reader.read() -> { done: true } can never finalize as succeeded.
    const finalizePromise = finishOnce(false);
    void (async () => {
      try {
        await reader.cancel(abortErr);
      } catch {
        // Ignore cancel errors while releasing the billing reservation.
      }
      await finalizePromise;
      try {
        activeController?.error(abortErr);
      } catch {
        // Controller may already be closed/errored.
      }
    })();
  };

  if (options?.signal) {
    if (options.signal.aborted) {
      onAbort();
    } else {
      options.signal.addEventListener("abort", onAbort, { once: true });
    }
  }

  const monitored = new ReadableStream<Uint8Array>({
    start(controller) {
      activeController = controller;
    },
    async pull(controller) {
      if (options?.signal?.aborted) {
        onAbort();
        return;
      }
      try {
        const { done, value } = await reader.read();
        if (done) {
          if (settled || options?.signal?.aborted) {
            await finishOnce(false);
            return;
          }
          buffer += decoder.decode();
          if (buffer.length > 0) {
            inspectDataStreamLine(buffer, state);
            buffer = "";
          }
          await finishOnce(!state.sawErrorFrame && state.sawTextChunk);
          controller.close();
          return;
        }

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          inspectDataStreamLine(line, state);
        }

        controller.enqueue(value);
      } catch (err) {
        await finishOnce(false);
        controller.error(err);
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } catch {
        // Ignore cancel errors while releasing the billing reservation.
      }
      await finishOnce(false);
    },
  });

  return new Response(monitored, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function createTurnFinalizer(
  supabase: NonNullable<typeof supabaseService>,
  wallet: string,
  turnId: string,
  stopTimers: () => void,
): (succeeded: boolean) => Promise<FinalizeOutcome> {
  let cached: Promise<FinalizeOutcome> | null = null;

  return (succeeded: boolean) => {
    if (cached) return cached;
    stopTimers();
    cached = (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const { data, error } = await supabase.rpc("finalize_creative_tv_agent_turn", {
          p_wallet_address: wallet,
          p_turn_id: turnId,
          p_succeeded: succeeded,
        });
        if (!error) {
          if (data === true) {
            return { finalized: true };
          }
          serverLogger.error(
            "[crtvai-billing] finalize rejected (turn expired or already settled)",
            { turnId, succeeded },
          );
          return { finalized: false, reason: "rejected" };
        }
        serverLogger.error(
          `[crtvai-billing] finalize RPC failed (attempt ${attempt + 1})`,
          error,
        );
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      return { finalized: false, reason: "rpc_error" };
    })();
    return cached;
  };
}

/**
 * Atomically reserves a starter turn or verified CRTVAI credit for the
 * authenticated wallet BEFORE invoking Hermes/Gemini, enforces a shared
 * execution deadline strictly below the lease expiry, renews the active lease
 * on a heartbeat (aborting immediately if renewal fails), and verifies that
 * finalization actually succeeded (`data === true`).
 */
export async function withAgentTurnEntitlement(
  options: {
    walletAddress: string;
    route: AgentRouteName;
    signal?: AbortSignal;
    executionBudgetMs?: number;
    renewIntervalMs?: number;
  },
  run: (ctx: TurnExecutionContext) => Promise<Response>,
): Promise<Response> {
  const wallet = normalizeWallet(options.walletAddress);

  if (!isAgentBillingAllowedForWallet(wallet)) {
    return agentBillingInternalOnlyResponse();
  }

  const supabase = supabaseService;
  if (!supabase) {
    serverLogger.error("[crtvai-billing] Supabase service client unavailable");
    return NextResponse.json(
      { error: "AI billing service unavailable", code: "BILLING_UNAVAILABLE" },
      { status: 503 },
    );
  }

  const { data, error } = await supabase.rpc("reserve_creative_tv_agent_turn", {
    p_wallet_address: wallet,
    p_route: options.route,
    p_free_limit: CREATIVE_TV_FREE_STARTER_TURNS,
    p_lease_seconds: AGENT_TURN_LEASE_SECONDS,
  });

  if (error) {
    serverLogger.error("[crtvai-billing] reserve RPC failed", error);
    return NextResponse.json(
      { error: "AI billing service unavailable", code: "BILLING_UNAVAILABLE" },
      { status: 503 },
    );
  }

  const reservation = (Array.isArray(data) ? data[0] : data) as
    | ReserveTurnRow
    | undefined;

  if (!reservation?.granted || !reservation.turn_id) {
    return crtvaiPaymentRequiredResponse(
      reservation?.remaining_free ?? 0,
      reservation?.available_credits ?? 0,
    );
  }

  const turnId = reservation.turn_id;
  const budgetMs = Math.max(10, options.executionBudgetMs ?? AGENT_TURN_EXECUTION_BUDGET_MS);
  const renewIntervalMs = Math.max(10, options.renewIntervalMs ?? AGENT_TURN_RENEW_INTERVAL_MS);
  const deadlineMs = Date.now() + budgetMs;
  const turnController = new AbortController();

  let deadlineTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    turnController.abort(new Error("Agent turn deadline exceeded"));
  }, budgetMs);

  let renewTimer: ReturnType<typeof setInterval> | null = setInterval(() => {
    if (turnController.signal.aborted) return;
    void (async () => {
      try {
        const { data: renewed, error: renewError } = await supabase.rpc(
          "renew_creative_tv_agent_turn_lease",
          {
            p_wallet_address: wallet,
            p_turn_id: turnId,
            p_extend_seconds: AGENT_TURN_RENEW_EXTEND_SECONDS,
          },
        );
        if (renewError || renewed !== true) {
          serverLogger.error("[crtvai-billing] lease renewal failed; aborting turn", {
            turnId,
            renewError,
            renewed,
          });
          turnController.abort(new Error("Agent turn lease lost"));
        }
      } catch (err) {
        serverLogger.error("[crtvai-billing] lease renewal threw; aborting turn", {
          turnId,
          err,
        });
        turnController.abort(new Error("Agent turn lease lost"));
      }
    })();
  }, renewIntervalMs);

  const stopTimers = () => {
    if (deadlineTimer) {
      clearTimeout(deadlineTimer);
      deadlineTimer = null;
    }
    if (renewTimer) {
      clearInterval(renewTimer);
      renewTimer = null;
    }
  };

  const sharedSignal = options.signal
    ? AbortSignal.any([turnController.signal, options.signal])
    : turnController.signal;

  const finalizeOnce = createTurnFinalizer(supabase, wallet, turnId, stopTimers);
  let deferred = false;
  let succeeded = false;
  let bufferedResponse: Response | null = null;
  let adjustedFree = reservation.remaining_free;
  let adjustedCredits = reservation.available_credits;

  const ctx: TurnExecutionContext = {
    turnId,
    signal: sharedSignal,
    deadlineMs,
    remainingBudgetMs: () => Math.max(0, deadlineMs - Date.now()),
    deferFinalize: (response, deferOptions) => {
      deferred = true;
      const wrapped = wrapMonitoredDataStreamResponse(
        response,
        async (ok) => {
          const outcome = await finalizeOnce(ok);
          deferOptions?.onStreamOutcome?.(ok, outcome.finalized);
          return outcome;
        },
        { signal: sharedSignal },
      );
      return attachEntitlementHeaders(
        wrapped,
        reservation.remaining_free,
        reservation.available_credits,
        turnId,
      );
    },
  };

  try {
    const response = await run(ctx);
    if (deferred) {
      return response;
    }

    bufferedResponse = response;
    succeeded = response.ok;
    adjustedCredits =
      reservation.source === "credit" && !succeeded
        ? reservation.available_credits + 1
        : reservation.available_credits;
    adjustedFree =
      reservation.source === "free" && !succeeded
        ? reservation.remaining_free + 1
        : reservation.remaining_free;
  } finally {
    if (!deferred) {
      const outcome = await finalizeOnce(succeeded);
      if (bufferedResponse) {
        bufferedResponse = attachEntitlementHeaders(
          bufferedResponse,
          adjustedFree,
          adjustedCredits,
          turnId,
          outcome.finalized ? "finalized" : "unverified",
        );
      }
    }
  }

  return bufferedResponse!;
}
