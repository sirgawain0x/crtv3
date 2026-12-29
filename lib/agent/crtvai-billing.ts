import "server-only";
import {
  erc20Abi,
  getAddress,
  isAddress,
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
  type AgentEntitlement,
  type CrtvaiQuote,
} from "./crtvai-config";

export type AgentRouteName = "creative-guide" | "creative-tv";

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
  order_id: string | null;
  lease_id: string | null;
};

type EntitlementRow = {
  remaining_free: number;
  available_credits: number;
  is_member: boolean;
};

export class AgentBillingError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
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
    blockTimestamp > Number(order.expires) + 825 ||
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

  const { receipt, block } = await fetchReceiptAndBlock(normalizedHash);
  if (block.hash !== receipt.blockHash) {
    return { verified: false, error: "Block confirmation mismatch; please retry" };
  }

  const payer = getAddress(wallet);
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

  const txLogKey = `${normalizedHash}:${matchingLog.logIndex}`;
  const { data: updated, error: updateError } = await supabase
    .from("creative_tv_agent_orders")
    .update({
      tx_log_key: txLogKey,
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

function attachEntitlementHeaders(
  response: Response,
  remainingFree: number,
  availableCredits: number,
): Response {
  try {
    response.headers.set("X-AI-Remaining", String(Math.max(0, remainingFree)));
    response.headers.set("X-AI-Credits", String(Math.max(0, availableCredits)));
    return response;
  } catch {
    const headers = new Headers(response.headers);
    headers.set("X-AI-Remaining", String(Math.max(0, remainingFree)));
    headers.set("X-AI-Credits", String(Math.max(0, availableCredits)));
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

/**
 * Atomically reserves a starter turn or verified CRTVAI credit for the
 * authenticated wallet BEFORE invoking Hermes/Gemini, and rolls back / releases
 * the lease if the upstream response fails (!response.ok or thrown error).
 */
export async function withAgentTurnEntitlement(
  options: { walletAddress: string; route: AgentRouteName },
  run: () => Promise<Response>,
): Promise<Response> {
  const wallet = normalizeWallet(options.walletAddress);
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
    p_lease_seconds: 120,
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

  if (!reservation?.granted) {
    return crtvaiPaymentRequiredResponse(
      reservation?.remaining_free ?? 0,
      reservation?.available_credits ?? 0,
    );
  }

  let succeeded = false;
  try {
    const response = await run();
    succeeded = response.ok;
    const adjustedCredits =
      reservation.source === "credit" && !succeeded
        ? reservation.available_credits + 1
        : reservation.available_credits;
    const adjustedFree =
      reservation.source === "free" && !succeeded
        ? reservation.remaining_free + 1
        : reservation.remaining_free;

    return attachEntitlementHeaders(response, adjustedFree, adjustedCredits);
  } finally {
    const { error: finalizeError } = await supabase.rpc(
      "finalize_creative_tv_agent_turn",
      {
        p_wallet_address: wallet,
        p_source: reservation.source,
        p_order_id: reservation.order_id,
        p_lease_id: reservation.lease_id,
        p_succeeded: succeeded,
      },
    );
    if (finalizeError) {
      serverLogger.error("[crtvai-billing] finalize RPC failed", finalizeError);
    }
  }
}
