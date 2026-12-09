"use client";

import { usePrivy } from "@privy-io/react-auth";
import React, { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { BaseError, UserRejectedRequestError, formatUnits, type Address } from "viem";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { useWalletAuth, type AuthHeaders } from "@/lib/auth/useWalletAuth";
import { USDC_TOKEN_DECIMALS } from "@/lib/contracts/USDCToken";
import { useSmartAccountClient } from "@/lib/wallet/react";
import {
  buildCommentTipTransfer, COMMENT_TIP_CALLS_ID_CLEARED_CODE, COMMENT_TIP_CHAIN_ID,
  COMMENT_TIP_STATUS_POLL_MAX_MS, COMMENT_TIP_STATUS_POLL_MS, commentTipNotRecordedMessage,
  commentTipStillPendingMessage, commentTipUnmatchedBatchMessage, getCommentTipRecipient,
  getCommentTipAmount, type CommentTipCents, type CommentTipRecord, type CommentTipStatus,
} from "@/lib/video/comment-tip";

type TipRequestError = Error & {
  tip?: CommentTipRecord | null;
  httpStatus?: number;
  retryAfterMs?: number;
  code?: string;
  cleared?: boolean;
};

type TipResult = {
  tip: CommentTipRecord | null;
  reserved?: boolean;
  error?: string;
  code?: string;
  cleared?: boolean;
};

export function CommentTipDialog({
  commentId, author, initialPayer, isReply, cents, status, tip, onTipChange, onClose, returnFocus,
}: {
  commentId: number;
  author: Address;
  initialPayer: Address;
  isReply: boolean;
  cents: CommentTipCents;
  status?: CommentTipStatus;
  tip: CommentTipRecord | null;
  onTipChange: (tip: CommentTipRecord | null) => void;
  onClose: () => void;
  returnFocus: () => void;
}) {
  const { client, address } = useSmartAccountClient();
  const { getAccessToken } = usePrivy();
  const { getAuthHeaders } = useWalletAuth();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const sendInFlight = useRef(false);
  const checkInFlight = useRef(false);
  const pollInFlight = useRef(false);
  const pollDelayRef = useRef(COMMENT_TIP_STATUS_POLL_MS);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearedCallsIdsRef = useRef(new Set<string>());
  const [activity, setActivity] = useState<"send" | null>(null);
  const [checking, setChecking] = useState(false);
  const sending = activity === "send";
  const busy = sending || checking;
  const [message, setMessage] = useState("");
  const recipient = getCommentTipRecipient(author, address ?? null);
  const onBase = client?.chain?.id === COMMENT_TIP_CHAIN_ID;
  const payer = initialPayer.toLowerCase();
  const samePayer = address?.toLowerCase() === payer && client?.account.address.toLowerCase() === payer;
  const activeWallet = useRef({ address, client, onBase });
  activeWallet.current = { address, client, onBase };
  const tipRef = useRef(tip);
  tipRef.current = tip;
  const displayAmount = formatUnits(getCommentTipAmount(tip?.cents ?? cents), USDC_TOKEN_DECIMALS);
  const locked = status !== undefined || tip !== null;
  const confirmed = status === "confirmed" || !!tip?.tx_hash;

  async function requestTip(headers: AuthHeaders, action: string, fields = {}): Promise<TipResult> {
    if (headers["X-Wallet-Address"].toLowerCase() !== payer) {
      throw new Error("Your wallet changed. Reopen the tip to continue.");
    }
    const token = await getAccessToken();
    if (!token) throw new Error("Sign in to tip.");
    const response = await fetch("/api/video-comments/tips", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action, commentId, ...fields }),
    });
    const result: TipResult = await response.json();
    if (!response.ok) {
      const failure = new Error(result.error ?? "Tip status is temporarily unavailable.") as TipRequestError;
      failure.tip = result.tip;
      failure.code = result.code;
      failure.cleared = result.cleared;
      failure.httpStatus = response.status;
      const retryAfter = response.headers.get("Retry-After");
      if (retryAfter) {
        const seconds = Number(retryAfter);
        if (Number.isFinite(seconds) && seconds > 0) failure.retryAfterMs = seconds * 1000;
      }
      throw failure;
    }
    return result;
  }

  function isUnmatchedBatchMessage(message: string) {
    return message === commentTipUnmatchedBatchMessage() || message.includes("did not pay this tip");
  }

  const bumpPollBackoff = useCallback((error: TipRequestError) => {
    if (error.httpStatus !== 503 && error.httpStatus !== 429) return;
    const next = error.retryAfterMs ??
      Math.min(pollDelayRef.current * 2, COMMENT_TIP_STATUS_POLL_MAX_MS);
    pollDelayRef.current = Math.max(next, COMMENT_TIP_STATUS_POLL_MS);
  }, []);

  function preserveLocalCallsIdOnErrorTipUpdate(
    tipUpdate: CommentTipRecord | null,
  ): CommentTipRecord | null {
    const local = tipRef.current;
    if (!local?.operation_id || clearedCallsIdsRef.current.has(local.operation_id)) {
      return tipUpdate;
    }
    if (tipUpdate === null) return local;
    if (tipUpdate.reservation_id !== local.reservation_id) return tipUpdate;
    if (tipUpdate.operation_id) return tipUpdate;
    return { ...tipUpdate, operation_id: local.operation_id };
  }

  function applyTipUpdateFromError(
    tipUpdate: CommentTipRecord | null | undefined,
    error: TipRequestError,
  ) {
    if (tipUpdate === undefined) return;
    if (error.code === COMMENT_TIP_CALLS_ID_CLEARED_CODE || error.cleared) {
      onTipChange(tipUpdate);
      return;
    }
    onTipChange(preserveLocalCallsIdOnErrorTipUpdate(tipUpdate));
  }

  function markCallsIdCleared(callsId: string) {
    clearedCallsIdsRef.current.add(callsId);
  }

  function consumeCallsIdCleared(error: TipRequestError, attemptedCallsId?: string | null): boolean {
    if (error.code !== COMMENT_TIP_CALLS_ID_CLEARED_CODE && !error.cleared) return false;
    if (attemptedCallsId) markCallsIdCleared(attemptedCallsId);
    if (error.tip !== undefined) onTipChange(error.tip);
    setMessage(error.message);
    return true;
  }

  function applyConfirmFailure(error: unknown, attemptedCallsId?: string | null) {
    if (!(error instanceof Error)) {
      setMessage("Tip status is temporarily unavailable.");
      return;
    }
    const tipError = error as TipRequestError;
    if (consumeCallsIdCleared(tipError, attemptedCallsId)) return;
    bumpPollBackoff(tipError);
    applyTipUpdateFromError(tipError.tip, tipError);
    if (
      isUnmatchedBatchMessage(error.message) ||
      error.message === commentTipStillPendingMessage()
    ) {
      setMessage(error.message);
      return;
    }
    if (!error.message.includes("still pending")) {
      setMessage(error.message);
    }
  }

  function isUserRejection(error: unknown) {
    return error instanceof UserRejectedRequestError ||
      (error instanceof BaseError && error.walk((cause) => cause instanceof UserRejectedRequestError) instanceof UserRejectedRequestError);
  }

  async function confirm(
    headers: AuthHeaders,
    submitted: CommentTipRecord,
    options?: { awaitWalletTx?: boolean },
  ) {
    if (!submitted.operation_id) return;
    let awaitedTxHash: string | undefined;
    let callsFailed = false;
    if (client && options?.awaitWalletTx) {
      try {
        awaitedTxHash = await client.waitForUserOperationTransaction({ hash: submitted.operation_id });
      } catch (error) {
        if (error instanceof Error && error.message === "Transaction reverted") {
          callsFailed = true;
        }
      }
    }
    const attemptedCallsId = submitted.operation_id;
    try {
      const result = await requestTip(headers, "confirm", {
        reservationId: submitted.reservation_id,
        ...(awaitedTxHash ? { txHash: awaitedTxHash } : {}),
      });
      if (result.cleared || result.code === COMMENT_TIP_CALLS_ID_CLEARED_CODE) {
        markCallsIdCleared(attemptedCallsId);
      }
      onTipChange(result.tip);
      if (!result.tip && (!options?.awaitWalletTx || callsFailed)) {
        setMessage("The transaction was reverted. No tip was sent.");
      }
    } catch (error) {
      if (error instanceof Error && consumeCallsIdCleared(error as TipRequestError, attemptedCallsId)) {
        return;
      }
      if (callsFailed && error instanceof Error && isUnmatchedBatchMessage(error.message)) {
        applyConfirmFailure(error, attemptedCallsId);
        return;
      }
      applyConfirmFailure(error, attemptedCallsId);
      if (error instanceof Error && error.message === commentTipNotRecordedMessage()) {
        throw error;
      }
    }
  }

  async function cancelReservation() {
    if (checkInFlight.current || sending || !tip?.reservation_id || tip.operation_id) return;
    checkInFlight.current = true;
    setMessage("");
    try {
      const headers = await getAuthHeaders();
      const result = await requestTip(headers, "release", { reservationId: tip.reservation_id });
      onTipChange(result.tip);
      if (!result.tip) setMessage("Tip cancelled.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Tip status is temporarily unavailable.");
    } finally {
      checkInFlight.current = false;
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sendInFlight.current || locked || !client || !onBase || !samePayer || !recipient) return;
    sendInFlight.current = true;
    setActivity("send");
    setMessage("");
    try {
      const headers = await getAuthHeaders();
      const { tip: reservation, reserved } = await requestTip(headers, "reserve", { cents });
      if (reservation === undefined) return;
      onTipChange(reservation);
      if (!reserved || !reservation) return;

      const latest = activeWallet.current;
      if (latest.address?.toLowerCase() !== payer || latest.client !== client || !latest.onBase ||
        reservation.recipient.toLowerCase() !== recipient.toLowerCase()) {
        const result = await requestTip(headers, "release", { reservationId: reservation.reservation_id });
        onTipChange(result.tip);
        setMessage("Your wallet or the recipient changed. Reopen the tip to continue.");
        return;
      }

      let operation;
      try {
        operation = await client.sendUserOperation({
          uo: buildCommentTipTransfer(reservation.recipient, getCommentTipAmount(reservation.cents)),
        });
      } catch (error) {
        if (isUserRejection(error)) {
          const result = await requestTip(headers, "release", { reservationId: reservation.reservation_id });
          onTipChange(result.tip);
          setMessage("The wallet declined the tip.");
        } else {
          setMessage("The wallet didn’t confirm submission. Check wallet activity before trying again.");
        }
        return;
      }
      const submitted = { ...reservation, operation_id: operation.hash };
      onTipChange(submitted);
      await requestTip(headers, "submitted", {
        reservationId: submitted.reservation_id, operationId: operation.hash,
      });
      await confirm(headers, submitted, { awaitWalletTx: true });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Tip status is temporarily unavailable.");
    } finally {
      sendInFlight.current = false;
      setActivity(null);
    }
  }

  type SyncPendingTipResult =
    | { status: "gone" }
    | { status: "cleared" }
    | {
        status: "pending";
        row: CommentTipRecord;
        serverOperationId: string | null;
        clientOperationId: string | null;
      };

  function localOperationIdForReservation(savedTip: CommentTipRecord): string | null {
    const localTip = tipRef.current;
    if (!localTip || localTip.reservation_id !== savedTip.reservation_id) return null;
    const operationId = localTip.operation_id ?? null;
    if (!operationId || clearedCallsIdsRef.current.has(operationId)) return null;
    return operationId;
  }

  async function syncPendingTip(
    headers: AuthHeaders,
    resubmitCallsId?: string | null,
  ): Promise<SyncPendingTipResult> {
    let { tip: savedTip } = await requestTip(headers, "status");
    if (!savedTip || savedTip.tx_hash) {
      onTipChange(savedTip);
      return { status: "gone" };
    }

    const localForReservation = localOperationIdForReservation(savedTip);
    if (
      resubmitCallsId &&
      resubmitCallsId === localForReservation &&
      !savedTip.operation_id
    ) {
      try {
        await requestTip(headers, "submitted", {
          reservationId: savedTip.reservation_id,
          operationId: resubmitCallsId,
        });
      } catch (error) {
        if (error instanceof Error && consumeCallsIdCleared(error as TipRequestError, resubmitCallsId)) {
          return { status: "cleared" };
        }
        throw error;
      }
      const resynced = await requestTip(headers, "status");
      savedTip = resynced.tip;
      if (!savedTip || savedTip.tx_hash) {
        onTipChange(savedTip);
        return { status: "gone" };
      }
    }

    const serverOperationId = savedTip.operation_id ?? null;
    const clientOperationId = !serverOperationId ? localOperationIdForReservation(savedTip) : null;
    const uiOperationId = serverOperationId ?? clientOperationId;
    const row = { ...savedTip, operation_id: uiOperationId };
    onTipChange(row);
    return { status: "pending", row, serverOperationId, clientOperationId };
  }

  async function confirmAfterSync(headers: AuthHeaders) {
    let synced = await syncPendingTip(headers);
    if (synced.status === "gone" || synced.status === "cleared") return;
    if (synced.serverOperationId) {
      await confirm(headers, { ...synced.row, operation_id: synced.serverOperationId });
      return;
    }
    const localId = synced.clientOperationId;
    if (!localId) return;
    try {
      await confirm(headers, { ...synced.row, operation_id: localId });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const tipError = error as TipRequestError;
      if (consumeCallsIdCleared(tipError, localId)) return;
      if (tipError.message !== commentTipNotRecordedMessage()) throw error;
      synced = await syncPendingTip(headers, localId);
      if (synced.status === "gone" || synced.status === "cleared") return;
      if (synced.status === "pending" && synced.serverOperationId) {
        await confirm(headers, { ...synced.row, operation_id: synced.serverOperationId });
        return;
      }
      return;
    }
  }

  const pollTipStatusRef = useRef<() => Promise<void>>(async () => {});
  async function pollTipStatus() {
    if (pollInFlight.current || sendInFlight.current || checkInFlight.current || !samePayer || !onBase) {
      return;
    }
    if (!tipRef.current?.operation_id) return;
    pollInFlight.current = true;
    try {
      const headers = await getAuthHeaders();
      await confirmAfterSync(headers);
    } catch (error) {
      if (error instanceof Error) applyConfirmFailure(error);
    } finally {
      pollInFlight.current = false;
    }
  }
  pollTipStatusRef.current = pollTipStatus;

  async function checkStatus() {
    if (checkInFlight.current || pollInFlight.current || !samePayer || !onBase) return;
    checkInFlight.current = true;
    setChecking(true);
    setMessage("");
    try {
      const headers = await getAuthHeaders();
      await confirmAfterSync(headers);
      const current = tipRef.current;
      if (current && !current.operation_id && !current.tx_hash) {
        setMessage("This tip is awaiting wallet confirmation. Check your wallet activity for this payment.");
      }
    } catch (error) {
      if (error instanceof Error) applyConfirmFailure(error);
      else setMessage("Tip status is temporarily unavailable.");
    } finally {
      checkInFlight.current = false;
      setChecking(false);
    }
  }

  useEffect(() => {
    if (confirmed || !tip?.operation_id || !samePayer || !onBase) {
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
      return;
    }
    pollDelayRef.current = COMMENT_TIP_STATUS_POLL_MS;
    let active = true;
    const schedulePoll = () => {
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
      pollTimerRef.current = setTimeout(() => {
        if (!active || pollInFlight.current || sendInFlight.current || checkInFlight.current) {
          schedulePoll();
          return;
        }
        void pollTipStatusRef.current().finally(() => {
          if (active) schedulePoll();
        });
      }, pollDelayRef.current);
    };
    schedulePoll();
    return () => {
      active = false;
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    };
  }, [confirmed, tip?.operation_id, tip?.reservation_id, samePayer, onBase]);

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !sendInFlight.current) onClose(); }}>
      <DialogContent
        className="max-h-[calc(100dvh_-_1rem)] w-[calc(100%_-_1rem)] max-w-sm overflow-y-auto"
        onOpenAutoFocus={(event) => { event.preventDefault(); titleRef.current?.focus(); }}
        onCloseAutoFocus={(event) => { event.preventDefault(); returnFocus(); }}
      >
        <DialogHeader className="pr-7 text-left">
          <DialogTitle ref={titleRef} tabIndex={-1} className="outline-none">{isReply ? "Tip reply author" : "Tip commenter"}</DialogTitle>
          <DialogDescription>Send USDC directly to this wallet on Base. Network fees may apply.</DialogDescription>
        </DialogHeader>
        <p className="break-all rounded-md bg-muted p-2 font-mono text-xs" aria-label="Recipient wallet">{author}</p>
        {confirmed ? (
          <>
            <p role="status">{tip ? `${displayAmount} USDC sent.` : "You already tipped this comment."}</p>
            {tip?.tx_hash && (
              <a className="text-sm underline" href={`https://basescan.org/tx/${tip.tx_hash}`} target="_blank" rel="noopener noreferrer">
                View transaction
              </a>
            )}
            <DialogFooter><Button type="button" onClick={onClose} disabled={sending}>Done</Button></DialogFooter>
          </>
        ) : (
          <form className="min-w-0 space-y-3" onSubmit={send}>
            {(!client || !samePayer || !onBase || !recipient) && (
              <p className="text-xs text-muted-foreground">
                {!client || !address ? "Connect your wallet to tip."
                  : !samePayer ? "Your wallet changed. Reopen the tip to continue."
                  : !onBase ? "Switch your wallet to Base to tip."
                  : "This wallet can’t send a tip to the selected recipient."}
              </p>
            )}
            {message && <p className="text-sm text-muted-foreground" role="status">{message}</p>}
            <DialogFooter className="gap-2 sm:space-x-0">
              <Button type="button" variant="outline" disabled={sending} onClick={onClose}>
                {locked ? "Close" : "Cancel"}
              </Button>
              {locked ? (
                <>
                  {!tip?.operation_id && (
                    <Button type="button" variant="outline" disabled={sending || !samePayer} onClick={cancelReservation}>
                      Cancel tip
                    </Button>
                  )}
                  <Button type="button" disabled={sending || !samePayer || !onBase} onClick={checkStatus}>
                    {activity === "send" && !tip?.operation_id ? "Waiting for wallet…" : checking ? "Checking tip…" : "Check status"}
                  </Button>
                </>
              ) : (
                <Button type="submit" disabled={busy || !recipient || !onBase || !samePayer}>
                  {busy ? "Preparing tip…" : `Send ${displayAmount} USDC`}
                </Button>
              )}
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
