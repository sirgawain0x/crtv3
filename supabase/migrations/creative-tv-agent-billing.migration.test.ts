import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const db = new PGlite();
const WALLET_A = "0x" + "1".repeat(40);
const WALLET_B = "0x" + "2".repeat(40);
const TREASURY = "0x" + "9".repeat(40);
const TX_LOG_1 = `0x${"a".repeat(64)}:0`;
const ORDER_1 = "11111111-1111-4111-8111-111111111111";
const ORDER_2 = "22222222-2222-4222-8222-222222222222";

type ReserveRow = {
  granted: boolean;
  source: string;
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

beforeAll(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
  `);
  await db.exec(
    readFileSync(
      new URL("./20261229000001_creative_tv_agent_billing.sql", import.meta.url),
      "utf8",
    ),
  );
}, 30_000);

afterAll(() => db.close());

beforeEach(async () => {
  await db.exec(`
    truncate table public.creative_tv_agent_turns;
    truncate table public.creative_tv_agent_orders cascade;
    truncate table public.creative_tv_agent_usage;
  `);
});

describe("creative_tv_agent_billing migration", () => {
  it("grants exactly 3 free starter turns with unique turn_ids and rejects the 4th", async () => {
    const turnIds = new Set<string>();
    for (let expectedRemaining = 2; expectedRemaining >= 0; expectedRemaining--) {
      const { rows } = await db.query<ReserveRow>(
        "select * from public.reserve_creative_tv_agent_turn($1, 'creative-guide', 3, 120)",
        [WALLET_A],
      );
      expect(rows[0]).toMatchObject({
        granted: true,
        source: "free",
        remaining_free: expectedRemaining,
        available_credits: 0,
        order_id: null,
        lease_id: null,
      });
      expect(rows[0].turn_id).toBeTruthy();
      turnIds.add(rows[0].turn_id!);
    }
    expect(turnIds.size).toBe(3);

    const fourth = await db.query<ReserveRow>(
      "select * from public.reserve_creative_tv_agent_turn($1, 'creative-tv', 3, 120)",
      [WALLET_A],
    );
    expect(fourth.rows[0]).toMatchObject({
      granted: false,
      source: "none",
      remaining_free: 0,
      available_credits: 0,
      turn_id: null,
    });
  });

  it("finalizes free turn refunds idempotently so duplicate finalize calls cannot grant extra turns", async () => {
    const first = await db.query<ReserveRow>(
      "select * from public.reserve_creative_tv_agent_turn($1, 'creative-guide', 3, 120)",
      [WALLET_A],
    );
    await db.query(
      "select * from public.reserve_creative_tv_agent_turn($1, 'creative-guide', 3, 120)",
      [WALLET_A],
    );

    const r1 = await db.query<{ finalize_creative_tv_agent_turn: boolean }>(
      "select public.finalize_creative_tv_agent_turn($1, $2, false)",
      [WALLET_A, first.rows[0].turn_id],
    );
    expect(r1.rows[0].finalize_creative_tv_agent_turn).toBe(true);

    // Repeating failure finalize is a safe no-op (still 2 remaining, never 3).
    const r2 = await db.query<{ finalize_creative_tv_agent_turn: boolean }>(
      "select public.finalize_creative_tv_agent_turn($1, $2, false)",
      [WALLET_A, first.rows[0].turn_id],
    );
    expect(r2.rows[0].finalize_creative_tv_agent_turn).toBe(true);

    // Calling opposite outcome after finalized returns false without mutating usage.
    const r3 = await db.query<{ finalize_creative_tv_agent_turn: boolean }>(
      "select public.finalize_creative_tv_agent_turn($1, $2, true)",
      [WALLET_A, first.rows[0].turn_id],
    );
    expect(r3.rows[0].finalize_creative_tv_agent_turn).toBe(false);

    const ent = await db.query<EntitlementRow>(
      "select * from public.get_creative_tv_agent_entitlement($1, 3)",
      [WALLET_A],
    );
    expect(ent.rows[0]).toEqual({
      remaining_free: 2,
      available_credits: 0,
      is_member: false,
    });
  });

  it("leases verified CRTVAI credit once, prevents cross-wallet finalize, releases on failure, and consumes idempotently on success", async () => {
    await db.query(
      "insert into public.creative_tv_agent_usage (wallet_address, used, member) values ($1, 3, false)",
      [WALLET_A],
    );
    await db.query(
      `insert into public.creative_tv_agent_orders
        (id, wallet_address, treasury, amount, start_block, expires, tx_log_key)
       values ($1, $2, $3, '1000000000000000000', 100, 9999999999, $4)`,
      [ORDER_1, WALLET_A, TREASURY, TX_LOG_1],
    );

    const first = await db.query<ReserveRow>(
      "select * from public.reserve_creative_tv_agent_turn($1, 'creative-tv', 3, 120)",
      [WALLET_A],
    );
    expect(first.rows[0].granted).toBe(true);
    expect(first.rows[0].source).toBe("credit");
    expect(first.rows[0].order_id).toBe(ORDER_1);
    expect(first.rows[0].turn_id).toBeTruthy();

    // Concurrent reservation cannot double-spend the leased credit.
    const second = await db.query<ReserveRow>(
      "select * from public.reserve_creative_tv_agent_turn($1, 'creative-guide', 3, 120)",
      [WALLET_A],
    );
    expect(second.rows[0].granted).toBe(false);
    expect(second.rows[0].source).toBe("none");

    // Spoofed wallet B finalize cannot touch wallet A's turn.
    const spoofedFinalize = await db.query<{ finalize_creative_tv_agent_turn: boolean }>(
      "select public.finalize_creative_tv_agent_turn($1, $2, true)",
      [WALLET_B, first.rows[0].turn_id],
    );
    expect(spoofedFinalize.rows[0].finalize_creative_tv_agent_turn).toBe(false);

    // Release on upstream/stream failure.
    await db.query(
      "select public.finalize_creative_tv_agent_turn($1, $2, false)",
      [WALLET_A, first.rows[0].turn_id],
    );

    // Re-reserve and succeed -> marks spent.
    const retry = await db.query<ReserveRow>(
      "select * from public.reserve_creative_tv_agent_turn($1, 'creative-tv', 3, 120)",
      [WALLET_A],
    );
    expect(retry.rows[0].granted).toBe(true);
    expect(retry.rows[0].order_id).toBe(ORDER_1);

    await db.query(
      "select public.finalize_creative_tv_agent_turn($1, $2, true)",
      [WALLET_A, retry.rows[0].turn_id],
    );

    // Duplicate failure finalize after settled success cannot un-spend the order.
    const unspendAttempt = await db.query<{ finalize_creative_tv_agent_turn: boolean }>(
      "select public.finalize_creative_tv_agent_turn($1, $2, false)",
      [WALLET_A, retry.rows[0].turn_id],
    );
    expect(unspendAttempt.rows[0].finalize_creative_tv_agent_turn).toBe(false);

    const afterSpent = await db.query<ReserveRow>(
      "select * from public.reserve_creative_tv_agent_turn($1, 'creative-tv', 3, 120)",
      [WALLET_A],
    );
    expect(afterSpent.rows[0].granted).toBe(false);
  });

  it("reconciles expired reserved turns and releases stuck free slots and credit leases", async () => {
    // 1) Reserve all 3 free turns, then expire 1 of them.
    const r1 = await db.query<ReserveRow>(
      "select * from public.reserve_creative_tv_agent_turn($1, 'creative-guide', 3, 120)",
      [WALLET_A],
    );
    await db.query(
      "select * from public.reserve_creative_tv_agent_turn($1, 'creative-guide', 3, 120)",
      [WALLET_A],
    );
    await db.query(
      "select * from public.reserve_creative_tv_agent_turn($1, 'creative-guide', 3, 120)",
      [WALLET_A],
    );

    await db.query(
      "update public.creative_tv_agent_turns set reserved_until = NOW() - interval '5 minutes' where turn_id = $1",
      [r1.rows[0].turn_id],
    );

    // Entitlement check reconciles expired free turn automatically.
    const ent = await db.query<EntitlementRow>(
      "select * from public.get_creative_tv_agent_entitlement($1, 3)",
      [WALLET_A],
    );
    expect(ent.rows[0].remaining_free).toBe(1);

    // Late finalize against the expired turn does NOT double-refund.
    const lateFinalize = await db.query<{ finalize_creative_tv_agent_turn: boolean }>(
      "select public.finalize_creative_tv_agent_turn($1, $2, false)",
      [WALLET_A, r1.rows[0].turn_id],
    );
    expect(lateFinalize.rows[0].finalize_creative_tv_agent_turn).toBe(false);

    const entAfterLate = await db.query<EntitlementRow>(
      "select * from public.get_creative_tv_agent_entitlement($1, 3)",
      [WALLET_A],
    );
    expect(entAfterLate.rows[0].remaining_free).toBe(1);

    // 2) Now exhaust free turns and test expired credit lease reconciliation.
    await db.query(
      "select * from public.reserve_creative_tv_agent_turn($1, 'creative-guide', 3, 120)",
      [WALLET_A],
    );
    await db.query(
      `insert into public.creative_tv_agent_orders
        (id, wallet_address, treasury, amount, start_block, expires, tx_log_key)
       values ($1, $2, $3, '1000000000000000000', 100, 9999999999, $4)`,
      [ORDER_1, WALLET_A, TREASURY, TX_LOG_1],
    );

    const creditTurn = await db.query<ReserveRow>(
      "select * from public.reserve_creative_tv_agent_turn($1, 'creative-tv', 3, 120)",
      [WALLET_A],
    );
    expect(creditTurn.rows[0].granted).toBe(true);
    expect(creditTurn.rows[0].source).toBe("credit");

    await db.query(
      "update public.creative_tv_agent_turns set reserved_until = NOW() - interval '5 minutes' where turn_id = $1",
      [creditTurn.rows[0].turn_id],
    );
    await db.query(
      "update public.creative_tv_agent_orders set reserved_until = NOW() - interval '5 minutes' where id = $1",
      [ORDER_1],
    );

    const reclaimed = await db.query<{ reconcile_expired_creative_tv_agent_turns: number }>(
      "select public.reconcile_expired_creative_tv_agent_turns($1)",
      [WALLET_A],
    );
    expect(reclaimed.rows[0].reconcile_expired_creative_tv_agent_turns).toBe(1);

    const reReserved = await db.query<ReserveRow>(
      "select * from public.reserve_creative_tv_agent_turn($1, 'creative-tv', 3, 120)",
      [WALLET_A],
    );
    expect(reReserved.rows[0].granted).toBe(true);
    expect(reReserved.rows[0].order_id).toBe(ORDER_1);
  });

  it("rejects duplicate tx_log_key across orders and wallets", async () => {
    await db.query(
      `insert into public.creative_tv_agent_orders
        (id, wallet_address, treasury, amount, start_block, expires, tx_log_key)
       values ($1, $2, $3, '1000', 10, 9999999999, $4)`,
      [ORDER_1, WALLET_A, TREASURY, TX_LOG_1],
    );

    await expect(
      db.query(
        `insert into public.creative_tv_agent_orders
          (id, wallet_address, treasury, amount, start_block, expires, tx_log_key)
         values ($1, $2, $3, '1000', 10, 9999999999, $4)`,
        [ORDER_2, WALLET_B, TREASURY, TX_LOG_1],
      ),
    ).rejects.toThrow(/duplicate key value/i);
  });

  it("renews active turn and credit order leases and rejects expired/finalized/cross-wallet renewals", async () => {
    await db.query(
      "insert into public.creative_tv_agent_usage (wallet_address, used, member) values ($1, 3, false)",
      [WALLET_A],
    );
    await db.query(
      `insert into public.creative_tv_agent_orders
        (id, wallet_address, treasury, amount, start_block, expires, tx_log_key)
       values ($1, $2, $3, '1000000000000000000', 100, 9999999999, $4)`,
      [ORDER_1, WALLET_A, TREASURY, TX_LOG_1],
    );

    const creditTurn = await db.query<ReserveRow>(
      "select * from public.reserve_creative_tv_agent_turn($1, 'creative-tv', 3, 60)",
      [WALLET_A],
    );
    const turnId = creditTurn.rows[0].turn_id!;

    const beforeOrder = await db.query<{ reserved_until: Date }>(
      "select reserved_until from public.creative_tv_agent_orders where id = $1",
      [ORDER_1],
    );

    // Cross-wallet renewal denied.
    const spoofedRenew = await db.query<{ renew_creative_tv_agent_turn_lease: boolean }>(
      "select public.renew_creative_tv_agent_turn_lease($1, $2, 120)",
      [WALLET_B, turnId],
    );
    expect(spoofedRenew.rows[0].renew_creative_tv_agent_turn_lease).toBe(false);

    // Valid owner renewal extends both turn and order lease.
    const renewed = await db.query<{ renew_creative_tv_agent_turn_lease: boolean }>(
      "select public.renew_creative_tv_agent_turn_lease($1, $2, 120)",
      [WALLET_A, turnId],
    );
    expect(renewed.rows[0].renew_creative_tv_agent_turn_lease).toBe(true);

    const afterOrder = await db.query<{ reserved_until: Date }>(
      "select reserved_until from public.creative_tv_agent_orders where id = $1",
      [ORDER_1],
    );
    expect(afterOrder.rows[0].reserved_until.getTime()).toBeGreaterThan(
      beforeOrder.rows[0].reserved_until.getTime(),
    );

    // Finalized turn can no longer be renewed.
    await db.query(
      "select public.finalize_creative_tv_agent_turn($1, $2, true)",
      [WALLET_A, turnId],
    );
    const afterFinalize = await db.query<{ renew_creative_tv_agent_turn_lease: boolean }>(
      "select public.renew_creative_tv_agent_turn_lease($1, $2, 120)",
      [WALLET_A, turnId],
    );
    expect(afterFinalize.rows[0].renew_creative_tv_agent_turn_lease).toBe(false);
  });

  it("atomically claims a single submitting order per wallet and enforces the partial unique index and token-bound release", async () => {
    const nowEpoch = Math.floor(Date.now() / 1000);
    await db.query(
      `insert into public.creative_tv_agent_orders
        (id, wallet_address, treasury, amount, start_block, expires)
       values
        ($1, $2, $3, '1000', 10, $4),
        ($5, $2, $3, '1000', 10, $4)`,
      [ORDER_1, WALLET_A, TREASURY, nowEpoch + 120, ORDER_2],
    );

    type ClaimRow = {
      claimed: boolean;
      active_order_id: string | null;
      active_state: string;
      submission_token: string | null;
      reason: string;
    };

    // Truly simultaneous claim attempts for the same wallet & order: exactly 1 wins.
    const [claimA, claimB] = await Promise.all([
      db.query<ClaimRow>(
        "select * from public.claim_creative_tv_agent_order_submission($1, $2, $3)",
        [WALLET_A, ORDER_1, nowEpoch],
      ),
      db.query<ClaimRow>(
        "select * from public.claim_creative_tv_agent_order_submission($1, $2, $3)",
        [WALLET_A, ORDER_1, nowEpoch],
      ),
    ]);
    const results = [claimA.rows[0], claimB.rows[0]];
    const winners = results.filter((r) => r.claimed);
    const losers = results.filter((r) => !r.claimed);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0].reason).toBe("already_submitting");
    expect(losers[0].active_order_id).toBe(ORDER_1);

    // Second order for the same wallet is rejected while ORDER_1 is submitting.
    const secondOrder = await db.query<ClaimRow>(
      "select * from public.claim_creative_tv_agent_order_submission($1, $2, $3)",
      [WALLET_A, ORDER_2, nowEpoch],
    );
    expect(secondOrder.rows[0]).toMatchObject({
      claimed: false,
      active_order_id: ORDER_1,
      active_state: "submitting",
      reason: "another_submission_active",
    });

    // Partial unique index directly rejects a second submitting row for WALLET_A.
    await expect(
      db.query(
        "update public.creative_tv_agent_orders set submission_state = 'submitting' where id = $1",
        [ORDER_2],
      ),
    ).rejects.toThrow(/duplicate key value/i);

    // Wrong token / wrong wallet cannot release the claim.
    const badRelease = await db.query<{ release_creative_tv_agent_order_submission: boolean }>(
      "select public.release_creative_tv_agent_order_submission($1, $2, $3)",
      [WALLET_B, ORDER_1, winners[0].submission_token],
    );
    expect(badRelease.rows[0].release_creative_tv_agent_order_submission).toBe(false);

    // Valid token releases cleanly and allows claiming ORDER_2.
    const okRelease = await db.query<{ release_creative_tv_agent_order_submission: boolean }>(
      "select public.release_creative_tv_agent_order_submission($1, $2, $3)",
      [WALLET_A, ORDER_1, winners[0].submission_token],
    );
    expect(okRelease.rows[0].release_creative_tv_agent_order_submission).toBe(true);

    const reclaim = await db.query<ClaimRow>(
      "select * from public.claim_creative_tv_agent_order_submission($1, $2, $3)",
      [WALLET_A, ORDER_2, nowEpoch],
    );
    expect(reclaim.rows[0].claimed).toBe(true);
  });

  it("denies anon and authenticated roles access to tables and RPC functions", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      try {
        await expect(db.query("select * from public.creative_tv_agent_usage")).rejects.toThrow(/permission denied/i);
        await expect(db.query("select * from public.creative_tv_agent_orders")).rejects.toThrow(/permission denied/i);
        await expect(db.query("select * from public.creative_tv_agent_turns")).rejects.toThrow(/permission denied/i);
        await expect(
          db.query("select public.reconcile_expired_creative_tv_agent_turns($1)", [WALLET_A]),
        ).rejects.toThrow(/permission denied/i);
        await expect(
          db.query("select * from public.get_creative_tv_agent_entitlement($1, 3)", [WALLET_A]),
        ).rejects.toThrow(/permission denied/i);
        await expect(
          db.query("select * from public.reserve_creative_tv_agent_turn($1, 'creative-tv', 3, 120)", [WALLET_A]),
        ).rejects.toThrow(/permission denied/i);
        await expect(
          db.query("select public.finalize_creative_tv_agent_turn($1, $2, false)", [WALLET_A, ORDER_1]),
        ).rejects.toThrow(/permission denied/i);
        await expect(
          db.query("select public.renew_creative_tv_agent_turn_lease($1, $2, 60)", [WALLET_A, ORDER_1]),
        ).rejects.toThrow(/permission denied/i);
        await expect(
          db.query("select * from public.claim_creative_tv_agent_order_submission($1, $2, 100)", [WALLET_A, ORDER_1]),
        ).rejects.toThrow(/permission denied/i);
        await expect(
          db.query("select public.release_creative_tv_agent_order_submission($1, $2, $3)", [WALLET_A, ORDER_1, ORDER_2]),
        ).rejects.toThrow(/permission denied/i);
      } finally {
        await db.exec("reset role");
      }
    }
  });
});
