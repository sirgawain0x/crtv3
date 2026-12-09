import { NextRequest, NextResponse } from "next/server";
import { isAddress, isHash, type Hash } from "viem";
import { z } from "zod";
import { getPrivyUserId } from "@/lib/auth/privy-server-auth";
import { requireWalletAuth, WalletAuthError } from "@/lib/auth/require-wallet";
import { rateLimiters } from "@/lib/middleware/rateLimit";
import { supabaseService } from "@/lib/sdk/supabase/service";
import {
  COMMENT_TIP_CALLS_ID_CLEARED_CODE,
  commentTipNotRecordedMessage,
  commentTipStillPendingMessage,
  commentTipUnmatchedBatchMessage,
  createCommentTipReservationId,
  getCommentTipAmount,
  getCommentTipRecipient,
  hasCommentTipTransfer,
  isCommentTipPendingExpired,
  isLegacyV4UnsubmittedReservation,
  type CommentTipRecord,
} from "@/lib/video/comment-tip";
import {
  fetchWalletCallsStatus,
  isWalletCallsStatusActionable,
  isWalletCallsStatusFullyReverted,
  isWalletCallsStatusOffchainFailure,
  isWalletCallsStatusPending,
  isWalletCallsStatusVerifyReceipts,
  walletCallsReceiptForTipTransfer,
  walletCallsStatusRefusesResubmit,
} from "@/lib/video/comment-tip-wallet-calls";
import { serverLogger } from "@/lib/utils/logger";

const commentId = z.number().int().positive().max(2_147_483_647);
const reservationId = z.string().uuid();
const inputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status"), commentId }),
  z.object({ action: z.literal("reserve"), commentId, cents: z.number().int().min(1).max(5) }),
  z.object({ action: z.literal("submitted"), commentId, reservationId, operationId: z.string().min(1).max(256) }),
  z.object({
    action: z.literal("confirm"),
    commentId,
    reservationId,
    txHash: z.string().refine(isHash).optional(),
  }),
  z.object({ action: z.literal("release"), commentId, reservationId }),
]);

const fields = "comment_id,payer,recipient,cents,reservation_id,operation_id,tx_hash";
const noStore = { "Cache-Control": "no-store" };

function tipResponse(tip: CommentTipRecord | null, extra?: { reserved?: boolean }) {
  return NextResponse.json({ tip, ...extra }, { headers: noStore });
}

const TIP_RETRY_LATER_MESSAGE = "Tip status is temporarily unavailable. Please check again.";

function fail(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers: noStore });
}

function pendingTipResponse(message: string, tip: CommentTipRecord | null) {
  return NextResponse.json({ error: message, tip }, { status: 409, headers: noStore });
}

function retryableTipResponse(tip: CommentTipRecord, retryAfterSeconds = 15) {
  return NextResponse.json(
    { error: TIP_RETRY_LATER_MESSAGE, tip },
    {
      status: 503,
      headers: { ...noStore, "Retry-After": String(retryAfterSeconds) },
    },
  );
}

/** Submitted retries must not echo a null-operation_id row — the client may still hold a calls ID only locally. */
function retryableSubmittedGuardResponse(retryAfterSeconds = 15) {
  return NextResponse.json(
    { error: TIP_RETRY_LATER_MESSAGE },
    {
      status: 503,
      headers: { ...noStore, "Retry-After": String(retryAfterSeconds) },
    },
  );
}

function clearedTipResponse(tip: CommentTipRecord | null) {
  return NextResponse.json({
    error: commentTipUnmatchedBatchMessage(),
    tip,
    code: COMMENT_TIP_CALLS_ID_CLEARED_CODE,
    cleared: true,
  }, { status: 409, headers: noStore });
}

export async function GET(request: NextRequest) {
  const limited = await rateLimiters.generous(request);
  if (limited) return limited;
  const { searchParams } = request.nextUrl;
  const payer = searchParams.get("payer") || "";
  const videoId = commentId.safeParse(Number(searchParams.get("videoId")));
  if (!isAddress(payer) || !videoId.success) return fail("Invalid tip lookup.", 400);
  if (!supabaseService) return fail("Tip status is temporarily unavailable.", 503);

  const owner = await getPrivyUserId(request);
  if (!owner) return fail("Sign in to view your tip history.", 401);
  const { data, error } = await supabaseService.from("comment_tip_receipts")
    .select("comment_id,tx_hash,reservation_id,operation_id")
    .eq("owner_id", owner)
    .eq("payer", payer.toLowerCase())
    .eq("video_asset_id", videoId.data);
  if (error) {
    serverLogger.error("Failed to look up comment tip statuses", { code: error.code });
    return fail("Tip status is temporarily unavailable.", 503);
  }
  return NextResponse.json({
    tips: data.map((row) => ({
      commentId: row.comment_id,
      status: row.tx_hash ? "confirmed" : "pending",
      ...(row.tx_hash ? {} : {
        reservationId: row.reservation_id,
        operationId: row.operation_id,
      }),
    })),
  }, { headers: noStore });
}

export async function POST(request: NextRequest) {
  const limited = await rateLimiters.standard(request);
  if (limited) return limited;
  const parsed = inputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail("Invalid tip request.", 400);
  if (!supabaseService) return fail("Tipping is temporarily unavailable.", 503);

  const owner = await getPrivyUserId(request);
  if (!owner) return fail("Sign in to tip.", 401);
  try {
    const { address } = await requireWalletAuth(request);
    const payer = address.toLowerCase();
    const input = parsed.data;
    const db = supabaseService;
    const findTip = async () => {
      const { data, error } = await db.from("comment_tip_receipts").select(fields)
        .eq("owner_id", owner).eq("payer", payer).eq("comment_id", input.commentId).maybeSingle<CommentTipRecord>();
      if (error) throw error;
      return data;
    };
    const findPendingForRecipient = async (recipientAddress: string) => {
      const { data, error } = await db.from("comment_tip_receipts").select(fields)
        .eq("owner_id", owner).eq("payer", payer).eq("recipient", recipientAddress)
        .is("tx_hash", null).maybeSingle<CommentTipRecord>();
      if (error) throw error;
      return data;
    };
    const deleteUnsubmittedPendingTip = async (reservationId: string) => {
      const { error } = await db.from("comment_tip_receipts").delete()
        .eq("payer", payer).eq("owner_id", owner).eq("reservation_id", reservationId)
        .is("operation_id", null).is("tx_hash", null);
      if (error) throw error;
    };
    const deletePendingTipAfterCallsFailure = async (reservationId: string, callsId: string) => {
      const { error } = await db.from("comment_tip_receipts").delete()
        .eq("payer", payer).eq("owner_id", owner).eq("reservation_id", reservationId)
        .eq("operation_id", callsId).is("tx_hash", null);
      if (error) throw error;
    };
    const clearPendingTipOperationId = async (reservationId: string, callsId: string) => {
      const { error } = await db.from("comment_tip_receipts").update({ operation_id: null })
        .eq("payer", payer).eq("owner_id", owner).eq("reservation_id", reservationId)
        .eq("operation_id", callsId).is("tx_hash", null);
      if (error) throw error;
    };
    const tipTransferMatches = (
      callsStatus: Awaited<ReturnType<typeof fetchWalletCallsStatus>>,
      row: CommentTipRecord,
    ) => {
      const { receipt, txHash } = walletCallsReceiptForTipTransfer(callsStatus);
      return Boolean(txHash) &&
        hasCommentTipTransfer(receipt, row.payer, row.recipient, getCommentTipAmount(row.cents));
    };
    /** EIP-5792 via Alchemy `wallet_getCallsStatus` — refuse terminal batches; fail closed on lookup/unknown. */
    const refusedSubmittedCallsId = async (callsId: string, row: CommentTipRecord) => {
      try {
        const callsStatus = await fetchWalletCallsStatus(callsId);
        const status = callsStatus.status;
        if (typeof status !== "number" || Number.isNaN(status)) {
          return retryableSubmittedGuardResponse();
        }
        if (isWalletCallsStatusPending(status)) return null;
        if (!isWalletCallsStatusActionable(status)) return retryableSubmittedGuardResponse();
        if (walletCallsStatusRefusesResubmit(status, tipTransferMatches(callsStatus, row))) {
          return clearedTipResponse(await findTip());
        }
        return null;
      } catch (error) {
        serverLogger.warn("wallet_getCallsStatus check before submitted failed", {
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        return retryableSubmittedGuardResponse();
      }
    };
    const abandonUnmatchedBatch = async (reservationId: string, callsId: string) => {
      await clearPendingTipOperationId(reservationId, callsId);
      return clearedTipResponse(await findTip());
    };

    if (input.action === "reserve") {
      const { data: comment, error: commentError } = await db.from("video_comments")
        .select("video_asset_id,commenter_address").eq("id", input.commentId).eq("is_deleted", false).maybeSingle();
      if (commentError) throw commentError;
      if (!comment) return fail("This comment is unavailable.", 404);
      const recipient = getCommentTipRecipient(comment.commenter_address, payer);
      if (!recipient) return fail("This wallet can’t tip this comment.", 400);
      const recipientLower = recipient.toLowerCase();

      const reclaimExpiredPending = async (tip: CommentTipRecord) => {
        if (!isCommentTipPendingExpired(tip)) return false;
        await deleteUnsubmittedPendingTip(tip.reservation_id);
        return true;
      };
      const freeRecipientSlot = async (tip: CommentTipRecord) => {
        if (await reclaimExpiredPending(tip)) return true;
        if (!isLegacyV4UnsubmittedReservation(tip)) return false;
        await deleteUnsubmittedPendingTip(tip.reservation_id);
        return true;
      };

      const insertReservation = async () => db.from("comment_tip_receipts").insert({
        owner_id: owner, payer, recipient: recipientLower, comment_id: input.commentId,
        video_asset_id: comment.video_asset_id, cents: input.cents,
        reservation_id: createCommentTipReservationId(),
      }).select(fields).single<CommentTipRecord>();

      const currentTip = await findTip();
      if (currentTip?.tx_hash) return tipResponse(currentTip, { reserved: false });
      if (currentTip && await reclaimExpiredPending(currentTip)) {
        const retry = await insertReservation();
        if (!retry.error) return tipResponse(retry.data, { reserved: true });
        if (retry.error.code !== "23505") throw retry.error;
      } else if (currentTip) {
        return tipResponse(currentTip, { reserved: false });
      }

      const blocker = await findPendingForRecipient(recipientLower);
      if (blocker && blocker.comment_id !== input.commentId) {
        if (!await freeRecipientSlot(blocker)) {
          return fail("A tip to this comment or author is already recorded for this wallet.", 409);
        }
      }

      const { data, error } = await insertReservation();
      if (!error) return tipResponse(data, { reserved: true });
      if (error.code !== "23505") throw error;

      const existingTip = await findTip();
      if (existingTip && !existingTip.tx_hash) {
        if (await reclaimExpiredPending(existingTip)) {
          const retry = await insertReservation();
          if (!retry.error) return tipResponse(retry.data, { reserved: true });
          if (retry.error.code !== "23505") throw retry.error;
        }
        return tipResponse(existingTip, { reserved: false });
      }

      const recipientBlocker = await findPendingForRecipient(recipientLower);
      if (recipientBlocker && await freeRecipientSlot(recipientBlocker)) {
        const retry = await insertReservation();
        if (!retry.error) return tipResponse(retry.data, { reserved: true });
        if (retry.error.code !== "23505") throw retry.error;
      }
      return fail("A tip to this comment or author is already recorded for this wallet.", 409);
    }

    const tip = await findTip();
    if (input.action === "status") return tipResponse(tip);
    if (tip?.reservation_id !== input.reservationId) return fail("The tip reservation is unavailable.", 409);
    if (tip.tx_hash) return tipResponse(tip);

    if (input.action === "submitted") {
      if (!tip.operation_id) {
        const refused = await refusedSubmittedCallsId(input.operationId, tip);
        if (refused) return refused;
      }
      const { error } = await db.from("comment_tip_receipts").update({ operation_id: input.operationId })
        .eq("payer", payer).eq("comment_id", input.commentId)
        .eq("owner_id", owner).eq("reservation_id", tip.reservation_id)
        .is("operation_id", null).is("tx_hash", null);
      if (error) throw error;
      const submitted = await findTip();
      if (submitted?.operation_id !== input.operationId) return fail("Another operation is recorded for this tip.", 409);
      return tipResponse(submitted);
    }

    if (input.action === "confirm") {
      if (!tip.operation_id) return fail(commentTipNotRecordedMessage(), 409);
      const callsId = tip.operation_id;
      let callsStatus: Awaited<ReturnType<typeof fetchWalletCallsStatus>>;
      try {
        callsStatus = await fetchWalletCallsStatus(callsId);
      } catch (error) {
        serverLogger.warn("wallet_getCallsStatus failed for recorded calls ID", {
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        return retryableTipResponse(tip);
      }
      const status = callsStatus.status;
      if (typeof status !== "number" || Number.isNaN(status)) {
        return retryableTipResponse(tip);
      }
      if (!isWalletCallsStatusActionable(status)) {
        return retryableTipResponse(tip);
      }
      if (isWalletCallsStatusFullyReverted(status)) {
        await deletePendingTipAfterCallsFailure(tip.reservation_id, callsId);
        return tipResponse(await findTip());
      }
      if (isWalletCallsStatusOffchainFailure(status)) {
        const { receipt, txHash } = walletCallsReceiptForTipTransfer(callsStatus);
        const hasTransfer = Boolean(txHash) &&
          hasCommentTipTransfer(receipt, tip.payer, tip.recipient, getCommentTipAmount(tip.cents));
        if (hasTransfer && txHash) {
          const hash = txHash.toLowerCase() as Hash;
          const { error } = await db.from("comment_tip_receipts").update({ tx_hash: hash })
            .eq("payer", payer).eq("comment_id", input.commentId)
            .eq("owner_id", owner).eq("reservation_id", tip.reservation_id).is("tx_hash", null);
          if (error?.code === "23505") return fail("This transfer was already recorded. Check wallet activity.", 409);
          if (error) throw error;
          return tipResponse(await findTip());
        }
        return abandonUnmatchedBatch(tip.reservation_id, callsId);
      }
      if (isWalletCallsStatusVerifyReceipts(status)) {
        const { receipt, txHash } = walletCallsReceiptForTipTransfer(callsStatus);
        const hasTransfer = Boolean(txHash) &&
          hasCommentTipTransfer(receipt, tip.payer, tip.recipient, getCommentTipAmount(tip.cents));
        if (!hasTransfer) {
          return abandonUnmatchedBatch(tip.reservation_id, callsId);
        }
        const hash = txHash!.toLowerCase() as Hash;
        const { error } = await db.from("comment_tip_receipts").update({ tx_hash: hash })
          .eq("payer", payer).eq("comment_id", input.commentId)
          .eq("owner_id", owner).eq("reservation_id", tip.reservation_id).is("tx_hash", null);
        if (error?.code === "23505") return fail("This transfer was already recorded. Check wallet activity.", 409);
        if (error) throw error;
        return tipResponse(await findTip());
      }
      if (isWalletCallsStatusPending(status)) {
        return pendingTipResponse(commentTipStillPendingMessage(), tip);
      }
      return retryableTipResponse(tip);
    }

    if (tip.operation_id) {
      return fail("This tip was already submitted and can’t be cancelled here.", 409);
    }
    await deleteUnsubmittedPendingTip(tip.reservation_id);
    return tipResponse(await findTip());
  } catch (error) {
    if (error instanceof WalletAuthError) return fail(error.message, error.status);
    serverLogger.error("Comment tip update failed", {
      action: parsed.data.action,
      errorType: error instanceof Error ? error.name : "DatabaseOrUnexpectedError",
    });
    return fail("Tip status is temporarily unavailable. Please check again.", 503);
  }
}
