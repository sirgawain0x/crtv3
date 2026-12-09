// @vitest-environment jsdom
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { UserRejectedRequestError } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMMENT_TIP_CALLS_ID_CLEARED_CODE,
  COMMENT_TIP_STATUS_POLL_MAX_MS,
  COMMENT_TIP_STATUS_POLL_MS,
  commentTipNotRecordedMessage,
  commentTipStillPendingMessage,
  commentTipUnmatchedBatchMessage,
  type CommentTipRecord,
} from "@/lib/video/comment-tip";
import { CommentTipDialog } from "./CommentTipDialog";
import { VideoComments } from "./VideoComments";

const wallet = vi.hoisted(() => ({
  account: { address: "0x1111111111111111111111111111111111111111" },
  chain: { id: 8453 },
  sendUserOperation: vi.fn(),
  waitForUserOperationTransaction: vi.fn(),
}));
const smartAccount = vi.hoisted(() => ({
  address: undefined as `0x${string}` | undefined,
}));
const payer = "0x1111111111111111111111111111111111111111";
const author = "0x2222222222222222222222222222222222222222";
const eoa = "0x3333333333333333333333333333333333333333";
const txHash = `0x${"11".repeat(32)}` as const;

vi.mock("@/lib/hooks/accountkit/useModularAccount", () => ({
  default: () => smartAccount,
}));
vi.mock("@/lib/hooks/video/useVideoComments", () => ({
  useVideoComments: () => ({
    comments: [{ id: 1, commenter_address: author, content: "A comment", created_at: "2026-01-01" }],
    commentCount: 1,
  }),
}));
vi.mock("@/components/heartbit/HeartBitProvider", () => ({
  HeartBitProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/heartbit/CommentHeartBitButton", () => ({ CommentHeartBitButton: () => null }));
vi.mock("@/components/User/UserDisplay", () => ({
  UserDisplayCompact: () => null,
  UserNameDisplay: () => null,
}));
vi.mock("@/lib/wallet/react", () => ({
  useUser: () => ({ address: eoa }),
  useSmartAccountClient: () => ({ client: wallet, address: wallet.account.address }),
}));
const getAccessToken = vi.hoisted(() => async () => "test-session");
vi.mock("@privy-io/react-auth", () => ({
  usePrivy: () => ({ getAccessToken }),
}));
vi.mock("@/lib/auth/useWalletAuth", () => ({
  useWalletAuth: () => ({ getAuthHeaders: async () => ({ "X-Wallet-Address": payer }) }),
}));

describe("Comment tips", () => {
  let root: Root;
  let container: HTMLElement;
  let record: CommentTipRecord | null;
  let staleList: boolean;
  const onClose = vi.fn();
  const returnFocus = vi.fn();

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    wallet.chain.id = 8453;
    smartAccount.address = payer;
    wallet.sendUserOperation.mockResolvedValue({ hash: "batch-id" });
    wallet.waitForUserOperationTransaction.mockResolvedValue(txHash);
    record = null;
    staleList = false;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
      const json = (body: unknown, ok = true, status = 200) => ({
        ok,
        status,
        headers: { get: () => null },
        json: async () => body,
      });
      if (!options?.body) {
        return json({ tips: record && !staleList
          ? [{ commentId: record.comment_id, status: record.tx_hash ? "confirmed" : "pending" }]
          : [] });
      }

      const body = JSON.parse(String(options.body));
      switch (body.action) {
        case "reserve":
          if (record) return json({ tip: record, reserved: false });
          record = {
            comment_id: body.commentId, payer, recipient: author, cents: body.cents,
            reservation_id: "reservation-id", operation_id: null, tx_hash: null,
          };
          return json({ tip: record, reserved: true });
        case "submitted":
          record = { ...record!, operation_id: body.operationId };
          break;
        case "confirm":
          if (body.txHash) {
            record = { ...record!, tx_hash: body.txHash };
            break;
          }
          return json({ error: commentTipStillPendingMessage(), tip: record }, false, 409);
        case "release":
          record = null;
          break;
      }
      return json({ tip: record });
    }));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  function DialogHarness({
    isReply, initialTip = null, initialStatus,
  }: { isReply: boolean; initialTip?: CommentTipRecord | null; initialStatus?: "pending" | "confirmed" }) {
    const [tip, setTip] = useState<CommentTipRecord | null>(initialTip);
    return (
      <CommentTipDialog
        commentId={1}
        author={author}
        initialPayer={payer}
        isReply={isReply}
        cents={3}
        status={initialStatus}
        tip={tip}
        onTipChange={setTip}
        onClose={onClose}
        returnFocus={returnFocus}
      />
    );
  }

  async function render(
    isReply = false,
    options: { initialTip?: CommentTipRecord | null; initialStatus?: "pending" | "confirmed" } = {},
  ) {
    await act(async () => root.render(<DialogHarness isReply={isReply} {...options} />));
  }

  async function submitTwice() {
    const form = document.querySelector('[role="dialog"] form')!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
  }

  it("previews the author and amount without spending, then confirms just one transfer", async () => {
    await render(true);
    expect(document.body.textContent).toContain("Tip reply author");
    expect(document.body.textContent).toContain(author);
    expect(document.body.textContent).toContain("Send 0.03 USDC");
    expect(document.querySelector("input")).toBeNull();
    expect(wallet.sendUserOperation).not.toHaveBeenCalled();

    await submitTwice();
    expect(wallet.sendUserOperation).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("0.03 USDC sent.");
    expect(document.querySelector("a")?.href).toBe(`https://basescan.org/tx/${txHash}`);
  });

  it("does not send on the wrong chain or after the wallet changes", async () => {
    wallet.chain.id = 1;
    await render();
    await submitTwice();
    expect(wallet.sendUserOperation).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Switch your wallet to Base");
    wallet.chain.id = 8453;
    wallet.account.address = eoa;
    try {
      await render();
      await submitTwice();
      expect(wallet.sendUserOperation).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("Your wallet changed");
    } finally {
      wallet.account.address = payer;
    }
  });

  function button(label: string) {
    const match = [...document.querySelectorAll("button")].find((item) => item.textContent === label);
    expect(match).toBeDefined();
    return match!;
  }

  it("waits for the smart account before offering a comment tip", async () => {
    smartAccount.address = undefined;
    await act(async () => root.render(<VideoComments videoAssetId={1} />));
    expect(document.body.textContent).not.toContain("1¢ Tip");

    smartAccount.address = payer;
    await act(async () => root.render(<VideoComments videoAssetId={1} />));
    await act(async () => button("1¢ Tip").click());
    expect(button("Send 0.01 USDC").disabled).toBe(false);
  });

  it("does not release when send fails after an ambiguous error", async () => {
    let released = false;
    wallet.sendUserOperation.mockRejectedValueOnce(new Error("Gas estimation failed"));
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
      const body = JSON.parse(String(options?.body));
      if (body.action === "release") released = true;
      const json = (payload: unknown) => ({ ok: true, json: async () => payload });
      if (body.action === "reserve") {
        record = {
          comment_id: body.commentId, payer, recipient: author, cents: body.cents,
          reservation_id: "reservation-id", operation_id: null, tx_hash: null,
        };
        return json({ tip: record, reserved: true });
      }
      if (body.action === "release") return json({ tip: null });
      return json({ tip: record });
    }));
    await render();
    await submitTwice();
    expect(released).toBe(false);
    expect(wallet.sendUserOperation).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("The wallet didn’t confirm submission");
  });

  it("releases when the user rejects the wallet request", async () => {
    let released = false;
    wallet.sendUserOperation.mockRejectedValueOnce(new UserRejectedRequestError(new Error("rejected")));
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
      const body = JSON.parse(String(options?.body));
      if (body.action === "release") released = true;
      const json = (payload: unknown) => ({ ok: true, json: async () => payload });
      if (body.action === "reserve") {
        record = {
          comment_id: body.commentId, payer, recipient: author, cents: body.cents,
          reservation_id: "reservation-id", operation_id: null, tx_hash: null,
        };
        return json({ tip: record, reserved: true });
      }
      if (body.action === "release") return json({ tip: null });
      return json({ tip: record });
    }));
    await render();
    await submitTwice();
    expect(released).toBe(true);
    expect(document.body.textContent).toContain("The wallet declined the tip");
  });

  it("keeps the local calls ID when submitted fails and hides Cancel on check status", async () => {
    wallet.sendUserOperation.mockResolvedValue({ hash: "local-batch-id" });
    let submittedCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
      const body = JSON.parse(String(options?.body));
      const json = (payload: unknown, ok = true, status = 200) => ({
        ok, status, headers: { get: () => null }, json: async () => payload,
      });
      if (body.action === "reserve") {
        record = {
          comment_id: body.commentId, payer, recipient: author, cents: body.cents,
          reservation_id: "reservation-id", operation_id: null, tx_hash: null,
        };
        return json({ tip: record, reserved: true });
      }
      if (body.action === "submitted") {
        submittedCalls += 1;
        return json({ error: "Tip status is temporarily unavailable." }, false);
      }
      if (body.action === "status") {
        return json({ tip: { ...record!, operation_id: null } });
      }
      if (body.action === "confirm") {
          return json({ error: "still pending" }, false, 409);
      }
      return json({ tip: record });
    }));
    await render();
    await submitTwice();
    expect(submittedCalls).toBe(1);
    await act(async () => button("Check status").click());
    expect(document.body.textContent).not.toContain("Cancel tip");
  });

  it("keeps Close available while a background status poll is in flight", async () => {
    vi.useFakeTimers();
    let releaseConfirm: (() => void) | null = null;
    try {
      const pendingWithOp: CommentTipRecord = {
        comment_id: 1, payer, recipient: author, cents: 3,
        reservation_id: "reservation-id", operation_id: "batch-id", tx_hash: null,
      };
      record = pendingWithOp;
      wallet.waitForUserOperationTransaction.mockImplementation(() => new Promise(() => {}));
      vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
        const body = options?.body ? JSON.parse(String(options.body)) : null;
        const json = (payload: unknown, ok = true, status = 200) => ({
          ok, status, headers: { get: () => null }, json: async () => payload,
        });
        if (body?.action === "confirm") {
          await new Promise<void>((resolve) => {
            releaseConfirm = resolve;
          });
          return json({ error: commentTipStillPendingMessage(), tip: record }, false, 409);
        }
        return json({ tip: record });
      }));
      await render(false, { initialTip: pendingWithOp, initialStatus: "pending" });
      const closeButton = button("Close");
      expect(closeButton.disabled).toBe(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(COMMENT_TIP_STATUS_POLL_MS);
      });
      expect(closeButton.disabled).toBe(false);
      await act(async () => closeButton.click());
      expect(onClose).toHaveBeenCalled();
      releaseConfirm?.();
    } finally {
      vi.useRealTimers();
    }
  });

  it("issues one server confirm per poll tick without blocking on viem wait", async () => {
    vi.useFakeTimers();
    try {
      let confirmCalls = 0;
      let statusCalls = 0;
      const pendingWithOp: CommentTipRecord = {
        comment_id: 1, payer, recipient: author, cents: 3,
        reservation_id: "reservation-id", operation_id: "batch-id", tx_hash: null,
      };
      record = pendingWithOp;
      wallet.waitForUserOperationTransaction.mockClear();
      vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
        const body = options?.body ? JSON.parse(String(options.body)) : null;
        const json = (payload: unknown, ok = true, status = 200) => ({
          ok, status, headers: { get: () => null }, json: async () => payload,
        });
        if (body?.action === "confirm") {
          confirmCalls += 1;
          return json({ error: commentTipStillPendingMessage(), tip: record }, false, 409);
        }
        if (body?.action === "status") {
          statusCalls += 1;
        }
        return json({ tip: record });
      }));
      await render(false, { initialTip: pendingWithOp, initialStatus: "pending" });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(COMMENT_TIP_STATUS_POLL_MS);
      });
      expect(confirmCalls).toBe(1);
      expect(statusCalls).toBe(1);
      expect(wallet.waitForUserOperationTransaction).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not poll while manual check status is in flight", async () => {
    vi.useFakeTimers();
    let releaseConfirm: (() => void) | null = null;
    try {
      const pendingWithOp: CommentTipRecord = {
        comment_id: 1, payer, recipient: author, cents: 3,
        reservation_id: "reservation-id", operation_id: "batch-id", tx_hash: null,
      };
      record = pendingWithOp;
      let confirmCalls = 0;
      vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
        const body = options?.body ? JSON.parse(String(options.body)) : null;
        const json = (payload: unknown, ok = true, status = 200) => ({
          ok, status, headers: { get: () => null }, json: async () => payload,
        });
        if (body?.action === "status") return json({ tip: record });
        if (body?.action === "confirm") {
          confirmCalls += 1;
          await new Promise<void>((resolve) => {
            releaseConfirm = resolve;
          });
          return json({ error: commentTipStillPendingMessage(), tip: record }, false, 409);
        }
        return json({ tip: record });
      }));
      await render(false, { initialTip: pendingWithOp, initialStatus: "pending" });
      await act(async () => {
        button("Check status").click();
        await Promise.resolve();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(COMMENT_TIP_STATUS_POLL_MS);
      });
      expect(confirmCalls).toBe(1);
      await act(async () => {
        releaseConfirm?.();
        await vi.runOnlyPendingTimersAsync();
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not resurrect a cleared calls ID on poll and shows Cancel tip", async () => {
    vi.useFakeTimers();
    try {
      let submittedCalls = 0;
      const clearedRow: CommentTipRecord = {
        comment_id: 1, payer, recipient: author, cents: 3,
        reservation_id: "reservation-id", operation_id: null, tx_hash: null,
      };
      const staleClient: CommentTipRecord = {
        ...clearedRow,
        operation_id: "batch-id",
      };
      record = { ...clearedRow, operation_id: "batch-id" };
      vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
        const body = options?.body ? JSON.parse(String(options.body)) : null;
        const json = (payload: unknown, ok = true, status = 200) => ({
          ok, status, headers: { get: () => null }, json: async () => payload,
        });
        if (body?.action === "status") return json({ tip: record });
        if (body?.action === "submitted") {
          submittedCalls += 1;
          return json({ tip: record });
        }
        if (body?.action === "confirm") {
          record = clearedRow;
          return json({
            error: commentTipUnmatchedBatchMessage(),
            tip: clearedRow,
            code: COMMENT_TIP_CALLS_ID_CLEARED_CODE,
            cleared: true,
          }, false, 409);
        }
        return json({ tip: record });
      }));
      await render(false, { initialTip: staleClient, initialStatus: "pending" });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(COMMENT_TIP_STATUS_POLL_MS);
        await vi.runOnlyPendingTimersAsync();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(COMMENT_TIP_STATUS_POLL_MS);
        await vi.runOnlyPendingTimersAsync();
      });
      expect(submittedCalls).toBe(0);
      expect(document.body.textContent).toContain("Cancel tip");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the cleared-batch message after resubmit refuses a stale calls ID", async () => {
    const reservationId = "reservation-id";
    const staleCallsId = "batch-id";
    const clearedRow: CommentTipRecord = {
      comment_id: 1, payer, recipient: author, cents: 3,
      reservation_id: reservationId, operation_id: null, tx_hash: null,
    };
    record = { ...clearedRow, operation_id: null };
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
      const body = options?.body ? JSON.parse(String(options.body)) : null;
      const json = (payload: unknown, ok = true, status = 200) => ({
        ok, status, headers: { get: () => null }, json: async () => payload,
      });
      if (body?.action === "status") return json({ tip: record });
      if (body?.action === "confirm") {
        return json({ error: commentTipNotRecordedMessage(), tip: record }, false, 409);
      }
      if (body?.action === "submitted") {
        return json({
          error: commentTipUnmatchedBatchMessage(),
          tip: clearedRow,
          code: COMMENT_TIP_CALLS_ID_CLEARED_CODE,
          cleared: true,
        }, false, 409);
      }
      return json({ tip: record });
    }));
    await render(false, {
      initialTip: {
        ...clearedRow,
        operation_id: staleCallsId,
      },
      initialStatus: "pending",
    });
    await act(async () => button("Check status").click());
    expect(document.body.textContent).toContain("did not pay this tip");
    expect(document.body.textContent).not.toContain(commentTipNotRecordedMessage());
  });

  it("stops cleanly when resubmit sync finds the tip already confirmed", async () => {
    const reservationId = "reservation-id";
    const localCallsId = "batch-id";
    let serverRecord: CommentTipRecord = {
      comment_id: 1, payer, recipient: author, cents: 3,
      reservation_id: reservationId, operation_id: null, tx_hash: null,
    };
    record = serverRecord;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
      const body = options?.body ? JSON.parse(String(options.body)) : null;
      const json = (payload: unknown, ok = true, status = 200) => ({
        ok, status, headers: { get: () => null }, json: async () => payload,
      });
      if (body?.action === "status") return json({ tip: serverRecord });
      if (body?.action === "confirm") {
        return json({ error: commentTipNotRecordedMessage(), tip: serverRecord }, false, 409);
      }
      if (body?.action === "submitted") {
        serverRecord = { ...serverRecord, operation_id: body.operationId, tx_hash: txHash };
        record = serverRecord;
        return json({ tip: serverRecord });
      }
      return json({ tip: serverRecord });
    }));
    await render(false, {
      initialTip: { ...serverRecord, operation_id: localCallsId },
      initialStatus: "pending",
    });
    await act(async () => button("Check status").click());
    expect(document.body.textContent).toContain("USDC sent");
    expect(document.body.textContent).not.toContain(commentTipNotRecordedMessage());
  });

  it("keeps the client calls ID on poll when submitted returns retryable 503", async () => {
    vi.useFakeTimers();
    const retryDelaySeconds = 20;
    try {
      let statusCalls = 0;
      const reservationId = "reservation-id";
      const localCallsId = "batch-id";
      const serverRecord: CommentTipRecord = {
        comment_id: 1, payer, recipient: author, cents: 3,
        reservation_id: reservationId, operation_id: null, tx_hash: null,
      };
      record = serverRecord;
      vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
        const body = options?.body ? JSON.parse(String(options.body)) : null;
        const json = (payload: unknown, ok = true, status = 200, headers: Record<string, string> | null = null) => ({
          ok, status,
          headers: { get: (name: string) => (headers && name === "Retry-After" ? headers["Retry-After"] : null) },
          json: async () => payload,
        });
        if (body?.action === "status") {
          statusCalls += 1;
          return json({ tip: serverRecord });
        }
        if (body?.action === "submitted") {
          return json(
            { error: "Tip status is temporarily unavailable. Please check again." },
            false,
            503,
            { "Retry-After": String(retryDelaySeconds) },
          );
        }
        if (body?.action === "confirm") {
          return json({ error: commentTipNotRecordedMessage(), tip: serverRecord }, false, 409);
        }
        return json({ tip: serverRecord });
      }));
      await render(false, {
        initialTip: { ...serverRecord, operation_id: localCallsId },
        initialStatus: "pending",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(COMMENT_TIP_STATUS_POLL_MS);
        await vi.runOnlyPendingTimersAsync();
      });
      expect(document.body.textContent).not.toContain("Cancel tip");
      expect(statusCalls).toBeGreaterThanOrEqual(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(retryDelaySeconds * 1000);
        await vi.runOnlyPendingTimersAsync();
      });
      expect(statusCalls).toBeGreaterThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the client calls ID on manual check when submitted returns retryable 503", async () => {
    const reservationId = "reservation-id";
    const localCallsId = "batch-id";
    const serverRecord: CommentTipRecord = {
      comment_id: 1, payer, recipient: author, cents: 3,
      reservation_id: reservationId, operation_id: null, tx_hash: null,
    };
    record = serverRecord;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
      const body = options?.body ? JSON.parse(String(options.body)) : null;
      const json = (payload: unknown, ok = true, status = 200, headers: Record<string, string> | null = null) => ({
        ok, status,
        headers: { get: (name: string) => (headers && name === "Retry-After" ? headers["Retry-After"] : null) },
        json: async () => payload,
      });
      if (body?.action === "status") return json({ tip: serverRecord });
      if (body?.action === "submitted") {
        return json(
          { error: "Tip status is temporarily unavailable. Please check again." },
          false,
          503,
          { "Retry-After": "15" },
        );
      }
      if (body?.action === "confirm") {
        return json({ error: commentTipNotRecordedMessage(), tip: serverRecord }, false, 409);
      }
      return json({ tip: serverRecord });
    }));
    await render(false, {
      initialTip: { ...serverRecord, operation_id: localCallsId },
      initialStatus: "pending",
    });
    await act(async () => button("Check status").click());
    expect(document.body.textContent).not.toContain("Cancel tip");
  });

  it("never submits a calls ID from a different reservation", async () => {
    vi.useFakeTimers();
    try {
      let submittedCalls = 0;
      const oldReservationId = "00000000-0000-4000-8000-000000000001";
      const newReservationId = "00000000-0000-4000-8000-000000000002";
      const serverRecord: CommentTipRecord = {
        comment_id: 1, payer, recipient: author, cents: 3,
        reservation_id: newReservationId, operation_id: null, tx_hash: null,
      };
      record = serverRecord;
      vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
        const body = options?.body ? JSON.parse(String(options.body)) : null;
        const json = (payload: unknown, ok = true, status = 200) => ({
          ok, status, headers: { get: () => null }, json: async () => payload,
        });
        if (body?.action === "status") return json({ tip: serverRecord });
        if (body?.action === "submitted") {
          submittedCalls += 1;
          return json({ tip: serverRecord });
        }
        if (body?.action === "confirm") {
          return json({ error: commentTipNotRecordedMessage(), tip: serverRecord }, false, 409);
        }
        return json({ tip: serverRecord });
      }));
      await render(false, {
        initialTip: {
          ...serverRecord,
          reservation_id: oldReservationId,
          operation_id: "old-batch-id",
        },
        initialStatus: "pending",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(COMMENT_TIP_STATUS_POLL_MS);
        await vi.runOnlyPendingTimersAsync();
      });
      expect(submittedCalls).toBe(0);
      expect(document.body.textContent).toContain("Cancel tip");
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries submitted on poll when the server never recorded the calls ID", async () => {
    vi.useFakeTimers();
    try {
      let submittedAttempts = 0;
      let confirmAfterSync = false;
      const reservationId = "reservation-id";
      const clientBatchId = "client-batch-id";
      const pendingClientOnly: CommentTipRecord = {
        comment_id: 1, payer, recipient: author, cents: 3,
        reservation_id: reservationId, operation_id: clientBatchId, tx_hash: null,
      };
      let serverRecord: CommentTipRecord = {
        ...pendingClientOnly,
        operation_id: null,
      };
      record = serverRecord;
      vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
        const body = options?.body ? JSON.parse(String(options.body)) : null;
        const json = (payload: unknown, ok = true, status = 200) => ({
          ok, status, headers: { get: () => null }, json: async () => payload,
        });
        if (!body) return json({ tip: serverRecord });
        if (body.action === "status") {
          return json({ tip: serverRecord });
        }
        if (body.action === "submitted") {
          submittedAttempts += 1;
          if (submittedAttempts === 1) {
            return json({ error: "Tip status is temporarily unavailable." }, false, 400);
          }
          serverRecord = { ...serverRecord, operation_id: body.operationId };
          record = serverRecord;
          return json({ tip: serverRecord });
        }
        if (body.action === "confirm") {
          if (!serverRecord.operation_id) {
            return json({ error: "The wallet operation is not recorded yet.", tip: serverRecord }, false, 409);
          }
          confirmAfterSync = true;
          serverRecord = { ...serverRecord, tx_hash: txHash };
          record = serverRecord;
          return json({ tip: serverRecord });
        }
        return json({ tip: serverRecord });
      }));
      await render(false, { initialTip: pendingClientOnly, initialStatus: "pending" });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(COMMENT_TIP_STATUS_POLL_MS);
        await vi.advanceTimersByTimeAsync(COMMENT_TIP_STATUS_POLL_MS);
      });
      expect(submittedAttempts).toBe(2);
      expect(confirmAfterSync).toBe(true);
      expect(document.body.textContent).toContain("USDC sent");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not confirm while a send is still in flight", async () => {
    vi.useFakeTimers();
    try {
      let confirmCalls = 0;
      let releaseSubmitted: (() => void) | null = null;
      wallet.sendUserOperation.mockResolvedValue({ hash: "batch-id" });
      wallet.waitForUserOperationTransaction.mockImplementation(() => new Promise(() => {}));
      vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
        const body = options?.body ? JSON.parse(String(options.body)) : null;
        const json = (payload: unknown, ok = true, status = 200) => ({
          ok, status, headers: { get: () => null }, json: async () => payload,
        });
        if (body?.action === "reserve") {
          record = {
            comment_id: body.commentId, payer, recipient: author, cents: body.cents,
            reservation_id: "reservation-id", operation_id: null, tx_hash: null,
          };
          return json({ tip: record, reserved: true });
        }
        if (body?.action === "submitted") {
          await new Promise<void>((resolve) => {
            releaseSubmitted = resolve;
          });
          record = { ...record!, operation_id: body.operationId };
          return json({ tip: record });
        }
        if (body?.action === "confirm") {
          confirmCalls += 1;
        }
        return json({ tip: record });
      }));
      await render();
      const form = document.querySelector('[role="dialog"] form')!;
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(COMMENT_TIP_STATUS_POLL_MS * 2);
      });
      expect(confirmCalls).toBe(0);
      await act(async () => {
        releaseSubmitted?.();
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the revert message when server confirm clears the row after status 500", async () => {
    vi.useFakeTimers();
    try {
      const pendingWithOp: CommentTipRecord = {
        comment_id: 1, payer, recipient: author, cents: 3,
        reservation_id: "reservation-id", operation_id: "batch-id", tx_hash: null,
      };
      record = pendingWithOp;
      vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
        const body = options?.body ? JSON.parse(String(options.body)) : null;
        const json = (payload: unknown, ok = true, status = 200) => ({
          ok, status, headers: { get: () => null }, json: async () => payload,
        });
        if (body?.action === "status") return json({ tip: record });
        if (body?.action === "confirm") return json({ tip: null });
        return json({ tip: record });
      }));
      await render(false, { initialTip: pendingWithOp, initialStatus: "pending" });
      await act(async () => button("Check status").click());
      expect(document.body.textContent).toContain("No tip was sent");
      expect(wallet.waitForUserOperationTransaction).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("schedules wallet status polling while a calls ID is recorded", async () => {
    const pollSpy = vi.spyOn(globalThis, "setTimeout");
    const pendingWithOp: CommentTipRecord = {
      comment_id: 1, payer, recipient: author, cents: 3,
      reservation_id: "reservation-id", operation_id: "batch-id", tx_hash: null,
    };
    await render(false, { initialTip: pendingWithOp, initialStatus: "pending" });
    expect(pollSpy).toHaveBeenCalledWith(expect.any(Function), COMMENT_TIP_STATUS_POLL_MS);
    pollSpy.mockRestore();
  });

  it("backs off polling after a retryable 503 confirm response", async () => {
    vi.useFakeTimers();
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    try {
      wallet.waitForUserOperationTransaction.mockRejectedValue(new Error("Timeout"));
      const pendingWithOp: CommentTipRecord = {
        comment_id: 1, payer, recipient: author, cents: 3,
        reservation_id: "reservation-id", operation_id: "batch-id", tx_hash: null,
      };
      record = pendingWithOp;
      vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
        const body = options?.body ? JSON.parse(String(options.body)) : null;
        const json = (payload: unknown, ok = true, status = 200) => ({
          ok,
          status,
          headers: { get: () => null },
          json: async () => payload,
        });
        if (!body) return json({ tip: record });
        if (body.action === "status") return json({ tip: record });
        if (body.action === "confirm") {
          return json({
            error: "Tip status is temporarily unavailable. Please check again.",
            tip: record,
          }, false, 503);
        }
        return json({ tip: record });
      }));
      await render(false, { initialTip: pendingWithOp, initialStatus: "pending" });
      timeoutSpy.mockClear();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(COMMENT_TIP_STATUS_POLL_MS);
      });
      const delays = timeoutSpy.mock.calls.map((call) => call[1] as number);
      expect(delays.some((delay) => delay >= COMMENT_TIP_STATUS_POLL_MS * 2)).toBe(true);
      expect(Math.max(...delays)).toBeLessThanOrEqual(COMMENT_TIP_STATUS_POLL_MAX_MS);
    } finally {
      vi.useRealTimers();
      timeoutSpy.mockRestore();
    }
  });

  it("confirms through repeated 1xx then shows Cancel when the server clears the calls ID on 400", async () => {
    vi.useFakeTimers();
    let confirmCalls = 0;
    const stillPending = commentTipStillPendingMessage();
    const unmatched = commentTipUnmatchedBatchMessage();
    wallet.waitForUserOperationTransaction.mockRejectedValue(new Error("Timeout"));
    const reservationId = "reservation-id";
    const pendingWithOp: CommentTipRecord = {
      comment_id: 1, payer, recipient: author, cents: 3,
      reservation_id: reservationId, operation_id: "batch-id", tx_hash: null,
    };
    record = pendingWithOp;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
      const body = options?.body ? JSON.parse(String(options.body)) : null;
      const json = (payload: unknown, ok = true, status = 200) => ({
        ok, status, headers: { get: () => null }, json: async () => payload,
      });
      if (!body) return json({ tip: record });
      if (body.action === "status") return json({ tip: record });
      if (body.action === "confirm") {
        confirmCalls += 1;
        if (confirmCalls <= 2) {
          return json({ error: stillPending, tip: record }, false, 409);
        }
        record = { ...record!, operation_id: null };
        return json({ error: unmatched, tip: record }, false, 409);
      }
      if (body.action === "release") return json({ tip: null });
      return json({ tip: record });
    }));
    await render(false, { initialTip: pendingWithOp, initialStatus: "pending" });
    expect(document.body.textContent).not.toContain("Cancel tip");
    for (let i = 0; i < 3; i += 1) {
      await act(async () => button("Check status").click());
    }
    expect(confirmCalls).toBe(3);
    expect(document.body.textContent).toContain("Cancel tip");
    vi.useRealTimers();
  });

  it("releases a legacy v4 pending null-op reservation after reload when reservation_id is known", async () => {
    let released = false;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
      const body = options?.body ? JSON.parse(String(options.body)) : null;
      const json = (payload: unknown, ok = true) => ({ ok, json: async () => payload });
      if (body?.action === "release") {
        released = true;
        return json({ tip: null });
      }
      return json({ tip: record });
    }));
    const legacyV4: CommentTipRecord = {
      comment_id: 1, payer, recipient: author, cents: 3,
      reservation_id: "4eb3e226-f5a1-4eb1-bcf2-039960fd8c54",
      operation_id: null, tx_hash: null,
    };
    await render(false, { initialTip: legacyV4, initialStatus: "pending" });
    await act(async () => button("Cancel tip").click());
    expect(released).toBe(true);
  });

  it("releases a pending null-op reservation after reload when reservation_id is known", async () => {
    let released = false;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
      const body = options?.body ? JSON.parse(String(options.body)) : null;
      const json = (payload: unknown, ok = true) => ({ ok, json: async () => payload });
      if (body?.action === "release") {
        released = true;
        return json({ tip: null });
      }
      return json({ tip: record });
    }));
    const reloadedTip: CommentTipRecord = {
      comment_id: 1, payer, recipient: author, cents: 3,
      reservation_id: "reservation-id", operation_id: null, tx_hash: null,
    };
    await render(false, { initialTip: reloadedTip, initialStatus: "pending" });
    expect(document.body.textContent).toContain("Cancel tip");
    await act(async () => button("Cancel tip").click());
    expect(released).toBe(true);
    expect(document.body.textContent).toContain("Tip cancelled");
  });

  it("shows an ambiguous batch message when confirm keeps the pending row", async () => {
    let confirmed = false;
    const ambiguous = commentTipUnmatchedBatchMessage();
    wallet.waitForUserOperationTransaction.mockRejectedValueOnce(new Error("Transaction reverted"));
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
      const body = JSON.parse(String(options?.body));
      if (body.action === "confirm") confirmed = true;
      const json = (payload: unknown, ok = true, status = 200) => ({
        ok, status, headers: { get: () => null }, json: async () => payload,
      });
      if (body.action === "reserve") {
        record = {
          comment_id: body.commentId, payer, recipient: author, cents: body.cents,
          reservation_id: "reservation-id", operation_id: null, tx_hash: null,
        };
        return json({ tip: record, reserved: true });
      }
      if (body.action === "submitted") {
        record = { ...record!, operation_id: body.operationId };
        return json({ tip: record });
      }
      if (body.action === "confirm") {
        record = { ...record!, operation_id: null };
        return json({ error: ambiguous, tip: record }, false, 409);
      }
      return json({ tip: record });
    }));
    await render();
    await submitTwice();
    expect(confirmed).toBe(true);
    expect(document.body.textContent).toContain("did not pay this tip");
    expect(document.body.textContent).not.toContain("No tip was sent");
  });

  it("asks the server to confirm after a calls status failure", async () => {
    let confirmed = false;
    wallet.waitForUserOperationTransaction.mockRejectedValueOnce(new Error("Transaction reverted"));
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
      const body = JSON.parse(String(options?.body));
      if (body.action === "confirm") confirmed = true;
      const json = (payload: unknown) => ({ ok: true, json: async () => payload });
      if (body.action === "reserve") {
        record = {
          comment_id: body.commentId, payer, recipient: author, cents: body.cents,
          reservation_id: "reservation-id", operation_id: null, tx_hash: null,
        };
        return json({ tip: record, reserved: true });
      }
      if (body.action === "submitted") {
        record = { ...record!, operation_id: body.operationId };
        return json({ tip: record });
      }
      if (body.action === "confirm") return json({ tip: null });
      return json({ tip: record });
    }));
    await render();
    await submitTwice();
    expect(confirmed).toBe(true);
    expect(document.body.textContent).toContain("No tip was sent");
  });

  it("restores an uncertain tip after closing and reopening the dialog", async () => {
    wallet.waitForUserOperationTransaction.mockRejectedValueOnce(new Error("Timeout"));
    await act(async () => root.render(<VideoComments videoAssetId={1} />));
    await act(async () => button("1¢ Tip").click());
    await submitTwice();
    expect(document.body.textContent).toContain("Check status");
    expect(document.body.textContent).not.toContain("Cancel tip");

    await act(async () => button("Close").click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => root.render(null));
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
      const body = options?.body ? JSON.parse(String(options.body)) : null;
      const json = (payload: unknown, ok = true, status = 200) => ({
        ok, status, headers: { get: () => null }, json: async () => payload,
      });
      if (!options?.body) {
        return json({
          tips: record && !staleList
            ? [{ commentId: record.comment_id, status: record.tx_hash ? "confirmed" : "pending" }]
            : [],
        });
      }
      if (body.action === "status") return json({ tip: record });
      if (body.action === "confirm" && record) {
        record = { ...record, tx_hash: txHash };
        return json({ tip: record });
      }
      return json({ tip: record });
    }));
    await act(async () => root.render(<VideoComments videoAssetId={1} />));
    await act(async () => button("Check tip status").click());
    expect(document.body.textContent).not.toContain("Send 0.01 USDC");
    await act(async () => {
      await button("Check status").click();
    });
    expect(wallet.sendUserOperation).toHaveBeenCalledTimes(1);
    expect(wallet.waitForUserOperationTransaction.mock.calls).toEqual([[{ hash: "batch-id" }]]);
    expect(document.body.textContent).toContain("0.01 USDC sent.");

    await act(async () => button("Done").click());
    expect(document.body.textContent).toContain("✓ Tipped");
    expect(document.body.textContent).not.toContain("1¢ Tip");

    await act(async () => root.render(null));
    await act(async () => root.render(<VideoComments videoAssetId={1} />));
    expect(document.body.textContent).toContain("✓ Tipped");
    expect(document.body.textContent).not.toContain("1¢ Tip");

    // A stale tab can still open the dialog, but the reservation blocks a second send.
    staleList = true;
    await act(async () => root.render(null));
    await act(async () => root.render(<VideoComments videoAssetId={1} />));
    await act(async () => button("1¢ Tip").click());
    await submitTwice();
    expect(wallet.sendUserOperation).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("✓ Tipped");
  });
});
