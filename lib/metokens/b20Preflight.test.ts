import { describe, expect, it, vi } from 'vitest';
import { zeroAddress } from 'viem';
import {
  B20_FACTORY_ADDRESS,
  B20_POLICY_REGISTRY_ADDRESS,
  PAUSABLE_FEATURE_TRANSFER,
  runB20WithdrawalPreflight,
  TRANSFER_EXECUTOR_POLICY,
  TRANSFER_RECEIVER_POLICY,
  TRANSFER_SENDER_POLICY,
} from './b20Preflight';

const TOKEN = '0xb2000000000000000000002D0BA3164cc74f58B7' as const;
const LEGACY_ERC20 = '0x4444444444444444444444444444444444444444' as const;
const DIAMOND = '0xba5502db2aC2cBff189965e991C07109B14eB3f5' as const;
const RECIPIENT = '0x3333333333333333333333333333333333333333' as const;

describe('runB20WithdrawalPreflight', () => {
  it('rejects zeroAddress and self-transfer to the token contract without RPC calls', async () => {
    const multicall = vi.fn();

    const zeroRes = await runB20WithdrawalPreflight({
      publicClient: { multicall },
      tokenAddress: TOKEN,
      diamondAddress: DIAMOND,
      recipient: zeroAddress,
    });
    expect(zeroRes.ok).toBe(false);
    if (!zeroRes.ok) expect(zeroRes.code).toBe('INVALID_RECIPIENT');

    const selfRes = await runB20WithdrawalPreflight({
      publicClient: { multicall },
      tokenAddress: TOKEN,
      diamondAddress: DIAMOND,
      recipient: TOKEN,
    });
    expect(selfRes.ok).toBe(false);
    if (!selfRes.ok) expect(selfRes.code).toBe('SELF_TRANSFER_BLOCKED');

    expect(multicall).not.toHaveBeenCalled();
  });

  it('confirms non-B20 legacy ERC-20 via B20Factory.isB20(address) === false and skips B20 checks', async () => {
    const multicall = vi.fn().mockResolvedValueOnce([false]);

    const res = await runB20WithdrawalPreflight({
      publicClient: { multicall },
      tokenAddress: LEGACY_ERC20,
      diamondAddress: DIAMOND,
      recipient: RECIPIENT,
    });
    expect(res).toEqual({
      ok: true,
      isB20: false,
      executorPolicyId: 0n,
      senderPolicyId: 0n,
      receiverPolicyId: 0n,
    });
    expect(multicall).toHaveBeenCalledTimes(1);
    expect(multicall.mock.calls[0][0].contracts[0]).toMatchObject({
      address: B20_FACTORY_ADDRESS,
      functionName: 'isB20',
      args: [LEGACY_ERC20],
    });
  });

  it('fails closed with PREFLIGHT_READ_ERROR when B20Factory.isB20 RPC fails', async () => {
    const multicall = vi
      .fn()
      .mockRejectedValueOnce(new Error('429 rate limit exceeded'));

    const res = await runB20WithdrawalPreflight({
      publicClient: { multicall },
      tokenAddress: TOKEN,
      diamondAddress: DIAMOND,
      recipient: RECIPIENT,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('PREFLIGHT_READ_ERROR');
  });

  it('rejects when confirmed B20 transfers are paused', async () => {
    const multicall = vi
      .fn()
      .mockResolvedValueOnce([true]) // isB20 === true
      .mockResolvedValueOnce([true, 1n, 2n, 3n]); // isPaused === true

    const res = await runB20WithdrawalPreflight({
      publicClient: { multicall },
      tokenAddress: TOKEN,
      diamondAddress: DIAMOND,
      recipient: RECIPIENT,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('TRANSFERS_PAUSED');
    expect(multicall).toHaveBeenCalledTimes(2);
    const b20Batch = multicall.mock.calls[1][0].contracts;
    expect(b20Batch[0]).toMatchObject({
      address: TOKEN,
      functionName: 'isPaused',
      args: [PAUSABLE_FEATURE_TRANSFER],
    });
    expect(b20Batch[1].args).toEqual([TRANSFER_EXECUTOR_POLICY]);
    expect(b20Batch[2].args).toEqual([TRANSFER_SENDER_POLICY]);
    expect(b20Batch[3].args).toEqual([TRANSFER_RECEIVER_POLICY]);
  });

  it('checks executor -> sender -> receiver policies against Diamond and payout wallet with zero oracle reads', async () => {
    const multicall = vi
      .fn()
      .mockResolvedValueOnce([true])
      .mockResolvedValueOnce([false, 11n, 22n, 33n])
      .mockResolvedValueOnce([true, true, true, true, true, true]);

    const res = await runB20WithdrawalPreflight({
      publicClient: { multicall },
      tokenAddress: TOKEN,
      diamondAddress: DIAMOND,
      recipient: RECIPIENT,
    });

    expect(res).toEqual({
      ok: true,
      isB20: true,
      executorPolicyId: 11n,
      senderPolicyId: 22n,
      receiverPolicyId: 33n,
    });

    const registryBatch = multicall.mock.calls[2][0].contracts;
    expect(registryBatch).toHaveLength(6);
    expect(registryBatch[0]).toMatchObject({
      address: B20_POLICY_REGISTRY_ADDRESS,
      functionName: 'policyExists',
      args: [11n],
    });
    expect(registryBatch[1]).toMatchObject({
      address: B20_POLICY_REGISTRY_ADDRESS,
      functionName: 'isAuthorized',
      args: [11n, DIAMOND],
    });
    expect(registryBatch[3]).toMatchObject({
      functionName: 'isAuthorized',
      args: [22n, DIAMOND],
    });
    expect(registryBatch[5]).toMatchObject({
      functionName: 'isAuthorized',
      args: [33n, RECIPIENT],
    });
  });

  it('fails with EXECUTOR_UNAUTHORIZED, SENDER_UNAUTHORIZED, RECEIVER_UNAUTHORIZED, or POLICY_MISSING', async () => {
    const execMc = vi
      .fn()
      .mockResolvedValueOnce([true])
      .mockResolvedValueOnce([false, 11n, 22n, 33n])
      .mockResolvedValueOnce([true, false, true, true, true, true]);
    const execRes = await runB20WithdrawalPreflight({
      publicClient: { multicall: execMc },
      tokenAddress: TOKEN,
      diamondAddress: DIAMOND,
      recipient: RECIPIENT,
    });
    expect(execRes.ok).toBe(false);
    if (!execRes.ok) expect(execRes.code).toBe('EXECUTOR_UNAUTHORIZED');

    const senderMc = vi
      .fn()
      .mockResolvedValueOnce([true])
      .mockResolvedValueOnce([false, 11n, 22n, 33n])
      .mockResolvedValueOnce([true, true, true, false, true, true]);
    const senderRes = await runB20WithdrawalPreflight({
      publicClient: { multicall: senderMc },
      tokenAddress: TOKEN,
      diamondAddress: DIAMOND,
      recipient: RECIPIENT,
    });
    expect(senderRes.ok).toBe(false);
    if (!senderRes.ok) expect(senderRes.code).toBe('SENDER_UNAUTHORIZED');

    const recvMc = vi
      .fn()
      .mockResolvedValueOnce([true])
      .mockResolvedValueOnce([false, 11n, 22n, 33n])
      .mockResolvedValueOnce([true, true, true, true, true, false]);
    const recvRes = await runB20WithdrawalPreflight({
      publicClient: { multicall: recvMc },
      tokenAddress: TOKEN,
      diamondAddress: DIAMOND,
      recipient: RECIPIENT,
    });
    expect(recvRes.ok).toBe(false);
    if (!recvRes.ok) expect(recvRes.code).toBe('RECEIVER_UNAUTHORIZED');

    const missingMc = vi
      .fn()
      .mockResolvedValueOnce([true])
      .mockResolvedValueOnce([false, 0n, 0n, 33n])
      .mockResolvedValueOnce([false, false]);
    const missingRes = await runB20WithdrawalPreflight({
      publicClient: { multicall: missingMc },
      tokenAddress: TOKEN,
      diamondAddress: DIAMOND,
      recipient: RECIPIENT,
    });
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) expect(missingRes.code).toBe('POLICY_MISSING');
  });
});
