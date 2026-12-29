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
export type AgentBillingMode = "internal" | "mainnet";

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

export type TurnExecutionContext = {
  turnId: string;
  deferFinalize: (
    response: Response,
    options?: { onStreamOutcome?: (succeeded: boolean) => void },
  ) => Response;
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

/**
 * Mainnet CRTVAI billing defaults to `"internal"` until explicitly promoted via
 * `CREATIVE_TV_AGENT_BILLING_MODE=mainnet` after staging/migration gates pass.
 */
export function getAgentBillingMode(): AgentBillingMode {
  const raw = process.env.CREATIVE_TV_AGENT_BILLING_MODE?.trim().toLowerCase();
  return raw === "mainnet" ? "mainnet" : "internal";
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
  turnId?: string | null,
): Response {
  const apply = (headers: Headers) => {
    headers.set("X-AI-Remaining", String(Math.max(0, remainingFree)));
    headers.set("X-AI-Credits", String(Math.max(0, availableCredits)));
    if (turnId) headers.set("X-AI-Turn-Id", turnId);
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
 *  - the consumer cancels/disconnects before EOF
 */
export function wrapMonitoredDataStreamResponse(
  response: Response,
  finalize: (succeeded: boolean) => Promise<void>,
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

  const finishOnce = async (succeeded: boolean) => {
    if (settled) return;
    settled = true;
    await finalize(succeeded);
  };

  const monitored = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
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
): (succeeded: boolean) => Promise<void> {
  let cached: Promise<void> | null = null;

  return (succeeded: boolean) => {
    if (cached) return cached;
    cached = (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const { error } = await supabase.rpc("finalize_creative_tv_agent_turn", {
          p_wallet_address: wallet,
          p_turn_id: turnId,
          p_succeeded: succeeded,
        });
        if (!error) return;
        serverLogger.error(
          `[crtvai-billing] finalize RPC failed (attempt ${attempt + 1})`,
          error,
        );
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
    })();
    return cached;
  };
}

/**
 * Atomically reserves a starter turn or verified CRTVAI credit for the
 * authenticated wallet BEFORE invoking Hermes/Gemini.
 *
 * Non-streaming responses finalize immediately in `finally`. Streaming responses
 * must call `ctx.deferFinalize(response)` so finalization waits for real stream
 * completion (never charging a failed/errored/cancelled HTTP 200 stream).
 */
export async function withAgentTurnEntitlement(
  options: { walletAddress: string; route: AgentRouteName },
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

  if (!reservation?.granted || !reservation.turn_id) {
    return crtvaiPaymentRequiredResponse(
      reservation?.remaining_free ?? 0,
      reservation?.available_credits ?? 0,
    );
  }

  const turnId = reservation.turn_id;
  const finalizeOnce = createTurnFinalizer(supabase, wallet, turnId);
  let deferred = false;
  let succeeded = false;

  const ctx: TurnExecutionContext = {
    turnId,
    deferFinalize: (response, deferOptions) => {
      deferred = true;
      const wrapped = wrapMonitoredDataStreamResponse(response, async (ok) => {
        await finalizeOnce(ok);
        deferOptions?.onStreamOutcome?.(ok);
      });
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

    succeeded = response.ok;
    const adjustedCredits =
      reservation.source === "credit" && !succeeded
        ? reservation.available_credits + 1
        : reservation.available_credits;
    const adjustedFree =
      reservation.source === "free" && !succeeded
        ? reservation.remaining_free + 1
        : reservation.remaining_free;

    return attachEntitlementHeaders(
      response,
      adjustedFree,
      adjustedCredits,
      turnId,
    );
  } finally {
    if (!deferred) {
      await finalizeOnce(succeeded);
    }
  }
}
