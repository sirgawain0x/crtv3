import type { Address, Hash } from "viem";
import {
  buildCrtvaiCheckoutCalls,
  type AgentEntitlement,
  type CrtvaiQuote,
} from "./crtvai-config";
import type { UserOperationCall } from "@/lib/wallet/smart-wallet-client";

export interface ChatMsg {
  role: "user" | "assistant";
  content: string;
}

export interface WalletScopedMessages {
  wallet: string | null;
  items: ChatMsg[];
}

export interface PendingCrtvaiCheckout {
  wallet: string;
  orderId: string;
  uoHash?: string;
  transactionHash?: string;
  topUp: boolean;
  amount: string;
  createdAt: number;
  permanentError?: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const MEMORY_KEY_PREFIX = "creative-guide:memory:";
export const PENDING_CHECKOUT_KEY_PREFIX = "creative-guide:pending-checkout:";
export const MAX_WALLET_MEMORY_MESSAGES = 12;

export function normalizeWalletKey(address: string | null | undefined): string | null {
  if (!address) return null;
  const trimmed = address.trim().toLowerCase();
  return /^0x[a-f0-9]{40}$/.test(trimmed) ? trimmed : null;
}

export function memoryKeyForWallet(wallet: string): string {
  return `${MEMORY_KEY_PREFIX}${wallet.toLowerCase()}`;
}

export function pendingCheckoutKeyForWallet(wallet: string): string {
  return `${PENDING_CHECKOUT_KEY_PREFIX}${wallet.toLowerCase()}`;
}

export function loadWalletMessages(
  storage: StorageLike | null,
  wallet: string | null,
  maxMessages = MAX_WALLET_MEMORY_MESSAGES,
): WalletScopedMessages {
  if (!storage || !wallet) {
    return { wallet: wallet ?? null, items: [] };
  }
  try {
    const raw = storage.getItem(memoryKeyForWallet(wallet));
    if (!raw) return { wallet, items: [] };
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { wallet, items: [] };
    const items = parsed
      .filter(
        (m): m is ChatMsg =>
          Boolean(m) &&
          (m.role === "user" || m.role === "assistant") &&
          typeof m.content === "string",
      )
      .slice(-maxMessages);
    return { wallet, items };
  } catch {
    return { wallet, items: [] };
  }
}

/**
 * Structurally prevents cross-wallet memory leaks: refuses to persist unless
 * `state.wallet` strictly matches `activeWallet`.
 */
export function saveWalletMessages(
  storage: StorageLike | null,
  activeWallet: string | null,
  state: WalletScopedMessages,
  maxMessages = MAX_WALLET_MEMORY_MESSAGES,
): boolean {
  if (
    !storage ||
    !activeWallet ||
    state.wallet !== activeWallet ||
    state.items.length === 0
  ) {
    return false;
  }
  try {
    storage.setItem(
      memoryKeyForWallet(activeWallet),
      JSON.stringify(state.items.slice(-maxMessages)),
    );
    return true;
  } catch {
    return false;
  }
}

export function clearWalletMessages(
  storage: StorageLike | null,
  wallet: string | null,
): void {
  if (!storage || !wallet) return;
  try {
    storage.removeItem(memoryKeyForWallet(wallet));
  } catch {
    // Ignore storage errors.
  }
}

export function loadPendingCheckout(
  storage: StorageLike | null,
  wallet: string | null,
): PendingCrtvaiCheckout | null {
  if (!storage || !wallet) return null;
  try {
    const raw = storage.getItem(pendingCheckoutKeyForWallet(wallet));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingCrtvaiCheckout>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.wallet !== wallet ||
      typeof parsed.orderId !== "string" ||
      parsed.orderId.length === 0 ||
      (typeof parsed.uoHash !== "string" && typeof parsed.transactionHash !== "string")
    ) {
      return null;
    }
    return {
      wallet,
      orderId: parsed.orderId,
      ...(typeof parsed.uoHash === "string" ? { uoHash: parsed.uoHash } : {}),
      ...(typeof parsed.transactionHash === "string"
        ? { transactionHash: parsed.transactionHash }
        : {}),
      topUp: Boolean(parsed.topUp),
      amount: typeof parsed.amount === "string" ? parsed.amount : "0",
      createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : Date.now(),
      ...(typeof parsed.permanentError === "string"
        ? { permanentError: parsed.permanentError }
        : {}),
    };
  } catch {
    return null;
  }
}

export function savePendingCheckout(
  storage: StorageLike | null,
  activeWallet: string | null,
  pending: PendingCrtvaiCheckout,
): boolean {
  if (!storage || !activeWallet || pending.wallet !== activeWallet) {
    return false;
  }
  try {
    storage.setItem(pendingCheckoutKeyForWallet(activeWallet), JSON.stringify(pending));
    return true;
  } catch {
    return false;
  }
}

export function clearPendingCheckout(
  storage: StorageLike | null,
  wallet: string | null,
): void {
  if (!storage || !wallet) return;
  try {
    storage.removeItem(pendingCheckoutKeyForWallet(wallet));
  } catch {
    // Ignore storage errors.
  }
}

export interface RequestToken {
  wallet: string | null;
  epoch: number;
  signal: AbortSignal;
  isCurrent: () => boolean;
}

/**
 * Tracks active wallet identity + monotonic epoch and aborts any in-flight
 * chat or checkout requests the instant the connected wallet changes.
 */
export class WalletRequestGuard {
  private activeWallet: string | null = null;
  private epoch = 0;
  private chatController: AbortController | null = null;
  private checkoutController: AbortController | null = null;

  getWallet(): string | null {
    return this.activeWallet;
  }

  switchWallet(nextWallet: string | null): void {
    if (this.activeWallet === nextWallet) return;
    this.activeWallet = nextWallet;
    this.epoch += 1;
    this.abortAll();
  }

  abortAll(): void {
    this.chatController?.abort();
    this.chatController = null;
    this.checkoutController?.abort();
    this.checkoutController = null;
  }

  beginChatRequest(): RequestToken {
    this.chatController?.abort();
    const controller = new AbortController();
    this.chatController = controller;
    const wallet = this.activeWallet;
    const epoch = this.epoch;
    return {
      wallet,
      epoch,
      signal: controller.signal,
      isCurrent: () =>
        this.activeWallet === wallet &&
        this.epoch === epoch &&
        !controller.signal.aborted,
    };
  }

  beginCheckoutRequest(): RequestToken {
    this.checkoutController?.abort();
    const controller = new AbortController();
    this.checkoutController = controller;
    const wallet = this.activeWallet;
    const epoch = this.epoch;
    return {
      wallet,
      epoch,
      signal: controller.signal,
      isCurrent: () =>
        this.activeWallet === wallet &&
        this.epoch === epoch &&
        !controller.signal.aborted,
    };
  }
}

export type CheckoutVerifyHttpResult = {
  ok: boolean;
  status: number;
  data: {
    verified?: boolean;
    error?: string;
    code?: string;
    entitlement?: AgentEntitlement;
  };
};

export type CheckoutStepResult =
  | { kind: "stale" }
  | { kind: "blocked_pending"; pending: PendingCrtvaiCheckout; message: string }
  | { kind: "quoted"; quote: CrtvaiQuote }
  | { kind: "topup_confirmed"; message: string }
  | { kind: "verified"; entitlement?: AgentEntitlement }
  | { kind: "verification_pending"; pending: PendingCrtvaiCheckout; message: string }
  | { kind: "permanent_error"; pending: PendingCrtvaiCheckout; message: string }
  | { kind: "error"; message: string; code?: string };

export interface ExecuteCrtvaiCheckoutParams {
  wallet: string;
  action: "quote" | "pay" | "mint" | "resume";
  quote: CrtvaiQuote | null;
  pending: PendingCrtvaiCheckout | null;
  storage: StorageLike | null;
  isCurrent: () => boolean;
  nowMs?: number;
  postCheckout: (payload: Record<string, unknown>) => Promise<CheckoutVerifyHttpResult>;
  sendUserOperation: (args: { uo: UserOperationCall[] }) => Promise<{ hash: string }>;
  waitForUserOperationTransaction: (args: { hash: string }) => Promise<Hash | Address>;
  onPendingChange?: (pending: PendingCrtvaiCheckout | null) => void;
  onStatusMessage?: (message: string) => void;
}

function isTransientVerifyStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

/**
 * Two-phase double-payment-safe checkout orchestrator:
 *  1. Persists `uoHash` immediately after `sendUserOperation` resolves.
 *  2. Persists `transactionHash` immediately after receipt confirmation.
 *  3. Blocks any new `pay`/`mint` call while a pending receipt exists.
 *  4. `resume` recovers and verifies the exact persisted receipt without ever
 *     calling `sendUserOperation` again.
 */
export async function executeCrtvaiCheckoutStep(
  params: ExecuteCrtvaiCheckoutParams,
): Promise<CheckoutStepResult> {
  const {
    wallet,
    action,
    quote,
    pending,
    storage,
    isCurrent,
    nowMs = Date.now(),
    postCheckout,
    sendUserOperation,
    waitForUserOperationTransaction,
    onPendingChange,
    onStatusMessage,
  } = params;

  if (action === "quote") {
    if (pending) {
      return {
        kind: "blocked_pending",
        pending,
        message: "Finish verifying your pending receipt before requesting a new quote.",
      };
    }
    const res = await postCheckout({ action: "quote" });
    if (!isCurrent()) return { kind: "stale" };
    if (!res.ok) {
      return {
        kind: "error",
        message: res.data.error || "Could not load CRTVAI quote.",
        code: res.data.code,
      };
    }
    return { kind: "quoted", quote: res.data as unknown as CrtvaiQuote };
  }

  let activePending: PendingCrtvaiCheckout | null = pending;

  if (action === "pay" || action === "mint") {
    if (activePending) {
      return {
        kind: "blocked_pending",
        pending: activePending,
        message:
          "A previous payment is still pending verification. Use Resume verification to recover it without paying again.",
      };
    }
    if (!quote || quote.payer.toLowerCase() !== wallet.toLowerCase()) {
      return { kind: "error", message: "Refresh the CRTVAI price quote first." };
    }
    if (nowMs >= quote.expires * 1000) {
      return { kind: "error", message: "Quote expired. Refresh the CRTVAI price." };
    }

    const isTopUp = action === "mint";
    onStatusMessage?.(
      isTopUp ? "Minting CRTVAI with 1 USDC on Base…" : "Sending CRTVAI on Base…",
    );

    const op = await sendUserOperation({
      uo: buildCrtvaiCheckoutCalls(quote, isTopUp),
    });

    // Persist immediately BEFORE awaiting confirmation or calling verify.
    activePending = {
      wallet,
      orderId: quote.id,
      uoHash: op.hash,
      topUp: isTopUp,
      amount: quote.amount,
      createdAt: nowMs,
    };
    savePendingCheckout(storage, wallet, activePending);
    if (!isCurrent()) return { kind: "stale" };
    onPendingChange?.(activePending);
  }

  if (!activePending) {
    return { kind: "error", message: "No pending CRTVAI payment found to resume." };
  }

  // Recover transaction hash if the user reloaded or confirmation previously timed out.
  let txHash = activePending.transactionHash;
  if (!txHash) {
    if (!activePending.uoHash) {
      return {
        kind: "error",
        message: "Pending payment is missing its operation hash.",
      };
    }
    onStatusMessage?.("Confirming transaction on Base…");
    try {
      const recovered = await waitForUserOperationTransaction({
        hash: activePending.uoHash,
      });
      txHash = String(recovered);
      activePending = {
        ...activePending,
        transactionHash: txHash,
        permanentError: undefined,
      };
      savePendingCheckout(storage, wallet, activePending);
      if (!isCurrent()) return { kind: "stale" };
      onPendingChange?.(activePending);
    } catch (err) {
      if (!isCurrent()) return { kind: "stale" };
      return {
        kind: "verification_pending",
        pending: activePending,
        message:
          "Confirmation is still pending on Base. Click 'Resume verification' to check the same operation without paying again.",
      };
    }
  }

  if (activePending.topUp) {
    clearPendingCheckout(storage, wallet);
    if (!isCurrent()) return { kind: "stale" };
    onPendingChange?.(null);
    return {
      kind: "topup_confirmed",
      message: "Top-up confirmed. Refresh quote to pay for your turn.",
    };
  }

  onStatusMessage?.("Verifying your CRTVAI transfer…");
  let verifyRes: CheckoutVerifyHttpResult;
  try {
    verifyRes = await postCheckout({
      action: "verify",
      orderId: activePending.orderId,
      transactionHash: txHash,
    });
  } catch {
    if (!isCurrent()) return { kind: "stale" };
    return {
      kind: "verification_pending",
      pending: activePending,
      message:
        "Your CRTVAI transfer succeeded on Base, but verification timed out. Click 'Resume verification' to recover your receipt without paying again.",
    };
  }

  if (!isCurrent()) return { kind: "stale" };

  if (verifyRes.ok && verifyRes.data.verified) {
    clearPendingCheckout(storage, wallet);
    onPendingChange?.(null);
    return { kind: "verified", entitlement: verifyRes.data.entitlement };
  }

  if (isTransientVerifyStatus(verifyRes.status)) {
    return {
      kind: "verification_pending",
      pending: activePending,
      message:
        verifyRes.data.error ||
        "Your CRTVAI transfer is recorded, but verification is temporarily unavailable. Click 'Resume verification' to retry without paying again.",
    };
  }

  const permanentMessage =
    verifyRes.data.error || "Transfer did not match the order for your wallet.";
  const updatedPending: PendingCrtvaiCheckout = {
    ...activePending,
    permanentError: permanentMessage,
  };
  savePendingCheckout(storage, wallet, updatedPending);
  onPendingChange?.(updatedPending);
  return {
    kind: "permanent_error",
    pending: updatedPending,
    message: permanentMessage,
  };
}
