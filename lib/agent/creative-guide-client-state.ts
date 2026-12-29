import type { Address, Hash } from "viem";
import {
  MOCK_CRTVAI_TX_PREFIX,
  buildCrtvaiCheckoutCalls,
  isAgentTopUpEnabled,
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

export type PendingCheckoutStatus = "submitting" | "submitted" | "confirmed";

export interface PendingCrtvaiCheckout {
  wallet: string;
  orderId: string;
  status: PendingCheckoutStatus;
  submissionId?: string;
  submissionToken?: string;
  uoHash?: string;
  transactionHash?: string;
  topUp: boolean;
  amount: string;
  expires: number;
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
const ORDER_EXPIRY_GRACE_SECONDS = 825;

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

export function createMockCheckoutHash(): Hash {
  const bytes = new Uint8Array(28);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const suffix = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${MOCK_CRTVAI_TX_PREFIX}${suffix}` as Hash;
}

export function isDefiniteUserRejection(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  if (code === 4001) return true;
  const message =
    err instanceof Error
      ? err.message
      : typeof (err as { message?: unknown }).message === "string"
        ? (err as { message: string }).message
        : "";
  return /user rejected|user denied|rejected the request|cancelled by user/i.test(
    message,
  );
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
      parsed.orderId.length === 0
    ) {
      return null;
    }

    const status: PendingCheckoutStatus =
      parsed.status === "confirmed" ||
      parsed.status === "submitted" ||
      parsed.status === "submitting"
        ? parsed.status
        : typeof parsed.transactionHash === "string"
          ? "confirmed"
          : typeof parsed.uoHash === "string"
            ? "submitted"
            : "submitting";

    const createdAt =
      typeof parsed.createdAt === "number" ? parsed.createdAt : Date.now();
    const expires =
      typeof parsed.expires === "number"
        ? parsed.expires
        : Math.floor(createdAt / 1000) + 75;

    return {
      wallet,
      orderId: parsed.orderId,
      status,
      ...(typeof parsed.submissionId === "string"
        ? { submissionId: parsed.submissionId }
        : {}),
      ...(typeof parsed.submissionToken === "string"
        ? { submissionToken: parsed.submissionToken }
        : {}),
      ...(typeof parsed.uoHash === "string" ? { uoHash: parsed.uoHash } : {}),
      ...(typeof parsed.transactionHash === "string"
        ? { transactionHash: parsed.transactionHash }
        : {}),
      topUp: Boolean(parsed.topUp),
      amount: typeof parsed.amount === "string" ? parsed.amount : "0",
      expires,
      createdAt,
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
    // Verify the write persisted cleanly (protects against silent quota/privacy-mode failures).
    const verified = loadPendingCheckout(storage, activeWallet);
    return Boolean(
      verified &&
        verified.wallet === activeWallet &&
        verified.orderId === pending.orderId &&
        verified.status === pending.status &&
        (pending.submissionId ? verified.submissionId === pending.submissionId : true),
    );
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
    status?: "verified" | "pending" | "expired_unpaid" | "not_found";
    verified?: boolean;
    claimed?: boolean;
    activeOrderId?: string | null;
    submissionToken?: string | null;
    reason?: string;
    permanent?: boolean;
    transactionHash?: string;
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
  | { kind: "auth_expired"; pending: PendingCrtvaiCheckout; message: string }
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

/**
 * Three-phase double-payment-safe checkout orchestrator:
 *  1. Persists `status: "submitting"` intent BEFORE calling `sendUserOperation`
 *     so even a lost bundler response prevents a duplicate payment.
 *  2. Persists `uoHash` (`status: "submitted"`) and `transactionHash`
 *     (`status: "confirmed"`) immediately as each resolves.
 *  3. On `resume`, reconciles on-chain order logs when `uoHash` is unknown,
 *     and preserves receipts across `401`/`403` auth expiry or transient errors
 *     until definitively resolved (`verified`, `expired_unpaid`, or `409 permanent`).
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
    const existingPending = pending ?? loadPendingCheckout(storage, wallet);
    if (existingPending) {
      onPendingChange?.(existingPending);
      return {
        kind: "blocked_pending",
        pending: existingPending,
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
    if (action === "mint" && !(quote?.topUpEnabled ?? isAgentTopUpEnabled())) {
      return {
        kind: "error",
        code: "TOPUP_DISABLED",
        message: "CRTVAI $1 top-up minting is disabled until tested separately.",
      };
    }

    // Re-read shared storage immediately so two simultaneous tabs cannot both send.
    const latestStoredPending = loadPendingCheckout(storage, wallet);
    const existingPending = activePending ?? latestStoredPending;
    if (existingPending) {
      onPendingChange?.(existingPending);
      return {
        kind: "blocked_pending",
        pending: existingPending,
        message:
          "A payment is already in progress or pending verification in this browser. Use Resume verification to recover it without paying again.",
      };
    }
    if (!quote || quote.payer.toLowerCase() !== wallet.toLowerCase()) {
      return { kind: "error", message: "Refresh the CRTVAI price quote first." };
    }
    if (nowMs >= quote.expires * 1000) {
      return { kind: "error", message: "Quote expired. Refresh the CRTVAI price." };
    }

    const isTopUp = action === "mint";
    const submissionId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${nowMs}-${Math.random().toString(36).slice(2)}`;

    let serverSubmissionToken: string | undefined;
    if (!isTopUp) {
      // Atomic server-side reservation per wallet prevents simultaneous tabs/devices
      // from both broadcasting even when both start with empty localStorage.
      const claimRes = await postCheckout({ action: "claim", orderId: quote.id });
      if (!isCurrent()) {
        if (claimRes.ok && claimRes.data.claimed && claimRes.data.submissionToken) {
          void postCheckout({
            action: "release",
            orderId: quote.id,
            submissionToken: claimRes.data.submissionToken,
          }).catch(() => {});
        }
        return { kind: "stale" };
      }
      if (claimRes.status === 401 || claimRes.status === 403) {
        return {
          kind: "error",
          code: "AUTH_EXPIRED",
          message: "Your wallet login expired. Please re-authorize and try again.",
        };
      }
      if (claimRes.ok && claimRes.data.reason === "already_has_credit") {
        return { kind: "verified", entitlement: claimRes.data.entitlement };
      }
      if (!claimRes.ok || !claimRes.data.claimed) {
        if (
          (claimRes.data.reason === "already_submitting" ||
            claimRes.data.reason === "another_submission_active") &&
          claimRes.data.activeOrderId
        ) {
          const blockedPending: PendingCrtvaiCheckout = {
            wallet,
            orderId: claimRes.data.activeOrderId,
            status: "submitting",
            topUp: false,
            amount: quote.amount,
            expires: quote.expires,
            createdAt: nowMs,
          };
          savePendingCheckout(storage, wallet, blockedPending);
          onPendingChange?.(blockedPending);
          return {
            kind: "blocked_pending",
            pending: blockedPending,
            message:
              claimRes.data.error ||
              "A payment is already in progress in another tab or session. Use Resume verification without paying again.",
          };
        }
        return {
          kind: "error",
          code: claimRes.data.code,
          message: claimRes.data.error || "Could not reserve checkout submission.",
        };
      }
      serverSubmissionToken = claimRes.data.submissionToken ?? undefined;
    }

    // Phase 1: persist checkout intent BEFORE calling the wallet/bundler.
    // Abort payment and release the server claim if persistence fails.
    activePending = {
      wallet,
      orderId: quote.id,
      status: "submitting",
      submissionId,
      ...(serverSubmissionToken ? { submissionToken: serverSubmissionToken } : {}),
      topUp: isTopUp,
      amount: quote.amount,
      expires: quote.expires,
      createdAt: nowMs,
    };
    const persisted = savePendingCheckout(storage, wallet, activePending);
    if (!persisted) {
      if (!isTopUp && serverSubmissionToken) {
        await postCheckout({
          action: "release",
          orderId: quote.id,
          submissionToken: serverSubmissionToken,
        }).catch(() => {});
      }
      return {
        kind: "error",
        code: "STORAGE_PERSISTENCE_FAILED",
        message:
          "Unable to save payment recovery state in browser storage. Payment was blocked to prevent double-charging.",
      };
    }
    onPendingChange?.(activePending);

    onStatusMessage?.(
      isTopUp ? "Minting CRTVAI with 1 USDC on Base…" : "Sending CRTVAI on Base…",
    );

    let uoHash: string;
    try {
      const op = await sendUserOperation({
        uo: buildCrtvaiCheckoutCalls(quote, isTopUp),
      });
      uoHash = op.hash;
    } catch (err) {
      if (isDefiniteUserRejection(err)) {
        clearPendingCheckout(storage, wallet);
        if (!isTopUp && serverSubmissionToken) {
          await postCheckout({
            action: "release",
            orderId: quote.id,
            submissionToken: serverSubmissionToken,
          }).catch(() => {});
        }
        if (!isCurrent()) return { kind: "stale" };
        onPendingChange?.(null);
        return { kind: "error", message: "Transaction cancelled in wallet." };
      }
      if (!isCurrent()) return { kind: "stale" };
      return {
        kind: "verification_pending",
        pending: activePending,
        message:
          "Your wallet submission status is uncertain. Click 'Resume verification' to check Base before sending another payment.",
      };
    }

    // Phase 2: persist operation hash immediately BEFORE awaiting confirmation.
    activePending = {
      ...activePending,
      status: "submitted",
      uoHash,
    };
    savePendingCheckout(storage, wallet, activePending);
    if (!isCurrent()) return { kind: "stale" };
    onPendingChange?.(activePending);
  }

  if (!activePending) {
    return { kind: "error", message: "No pending CRTVAI payment found to resume." };
  }

  // Uncertain submission (lost bundler response before uoHash was persisted):
  // reconcile strictly on-chain by orderId instead of ever re-sending.
  if (!activePending.transactionHash && !activePending.uoHash) {
    if (activePending.topUp) {
      const expiredAtMs = (activePending.expires + ORDER_EXPIRY_GRACE_SECONDS) * 1000;
      if (nowMs > expiredAtMs) {
        clearPendingCheckout(storage, wallet);
        onPendingChange?.(null);
        return {
          kind: "error",
          message: "Top-up submission expired. Refresh quote and check your balance before retrying.",
        };
      }
      return {
        kind: "verification_pending",
        pending: activePending,
        message:
          "Top-up submission status is uncertain. Wait a moment and check your balance before retrying.",
      };
    }

    onStatusMessage?.("Checking Base for your CRTVAI transfer…");
    let reconcileRes: CheckoutVerifyHttpResult;
    try {
      reconcileRes = await postCheckout({
        action: "reconcile",
        orderId: activePending.orderId,
      });
    } catch {
      if (!isCurrent()) return { kind: "stale" };
      return {
        kind: "verification_pending",
        pending: activePending,
        message:
          "Still checking Base for your pending CRTVAI transfer. Click 'Resume verification' again shortly — no new payment needed.",
      };
    }

    if (!isCurrent()) return { kind: "stale" };

    if (reconcileRes.status === 401 || reconcileRes.status === 403) {
      return {
        kind: "auth_expired",
        pending: activePending,
        message:
          "Your wallet login expired. Re-authorize your wallet and click 'Resume verification' to check your receipt — no new payment needed.",
      };
    }

    if (reconcileRes.ok && reconcileRes.data.status === "verified" && reconcileRes.data.verified) {
      clearPendingCheckout(storage, wallet);
      onPendingChange?.(null);
      return { kind: "verified", entitlement: reconcileRes.data.entitlement };
    }

    if (reconcileRes.ok && reconcileRes.data.status === "expired_unpaid") {
      clearPendingCheckout(storage, wallet);
      onPendingChange?.(null);
      return {
        kind: "error",
        message:
          "No on-chain CRTVAI transfer was found before the quote expired. You can request a fresh quote.",
      };
    }

    return {
      kind: "verification_pending",
      pending: activePending,
      message:
        "Still checking Base for your pending CRTVAI transfer. Click 'Resume verification' again shortly — no new payment needed.",
    };
  }

  // Recover transaction hash if the user reloaded or confirmation previously timed out.
  let txHash = activePending.transactionHash;
  if (!txHash && activePending.uoHash) {
    onStatusMessage?.("Confirming transaction on Base…");
    try {
      const recovered = await waitForUserOperationTransaction({
        hash: activePending.uoHash,
      });
      txHash = String(recovered);
      // Phase 3: persist confirmed transactionHash BEFORE calling verify.
      activePending = {
        ...activePending,
        status: "confirmed",
        transactionHash: txHash,
        permanentError: undefined,
      };
      savePendingCheckout(storage, wallet, activePending);
      if (!isCurrent()) return { kind: "stale" };
      onPendingChange?.(activePending);
    } catch {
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

  if (verifyRes.status === 401 || verifyRes.status === 403) {
    return {
      kind: "auth_expired",
      pending: activePending,
      message:
        "Your wallet login expired. Re-authorize your wallet and click 'Resume verification' to recover your receipt — no new payment needed.",
    };
  }

  if (verifyRes.ok && verifyRes.data.verified) {
    clearPendingCheckout(storage, wallet);
    onPendingChange?.(null);
    return { kind: "verified", entitlement: verifyRes.data.entitlement };
  }

  if (verifyRes.status === 409 && verifyRes.data.permanent === true) {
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

  return {
    kind: "verification_pending",
    pending: activePending,
    message:
      verifyRes.data.error ||
      "Your CRTVAI transfer is recorded, but verification is temporarily unavailable. Click 'Resume verification' to retry without paying again.",
  };
}
