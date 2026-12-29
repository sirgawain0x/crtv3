import { describe, expect, it } from 'vitest';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import { generatePrivateKey, privateKeyToAccount, type LocalAccount } from 'viem/accounts';
import { hashTypedData, recoverAddress } from 'viem';
import { createJsonSafeX402Signer } from './x402-signer';
import { toJsonSafeTypedData } from '../../wallet/json-safe-typed-data';

describe('x402 JSON-safe funding wallet signer', () => {
  it('creates a valid $0.005 EIP-3009 payload through a JSON-only signer', async () => {
    // Throwaway local signer: no RPC, no real wallet, no settlement.
    const local = privateKeyToAccount(generatePrivateKey());
    let signedHash: ReturnType<typeof hashTypedData> | undefined;
    const jsonOnlySigner: LocalAccount = {
      ...local,
      signTypedData: async (data) => {
        JSON.stringify(data); // reproduces Privy's JSON-RPC boundary
        signedHash = hashTypedData(data);
        return local.signTypedData(data);
      },
    };
    const requirements = {
      scheme: 'exact',
      network: 'eip155:8453' as const,
      asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      amount: '5000',
      payTo: '0x1111111111111111111111111111111111111111',
      maxTimeoutSeconds: 60,
      extra: { name: 'USD Coin', version: '2', assetTransferMethod: 'eip3009' },
    };
    await expect(new ExactEvmScheme(jsonOnlySigner).createPaymentPayload(2, requirements))
      .rejects.toThrow(/BigInt/);

    const wrapped = createJsonSafeX402Signer(jsonOnlySigner);
    expect(wrapped.address).toBe(local.address);
    const result = await new ExactEvmScheme(wrapped).createPaymentPayload(2, requirements);
    const payload = result.payload as {
      authorization: { from: string; to: string; value: string; validAfter: string; validBefore: string; nonce: `0x${string}` };
      signature: `0x${string}`;
    };
    expect(payload.authorization).toMatchObject({
      from: local.address,
      to: requirements.payTo,
      value: '5000',
    });
    expect(() => JSON.stringify(result)).not.toThrow();
    expect(signedHash).toBeDefined();
    const expectedHash = hashTypedData({
      domain: { name: 'USD Coin', version: '2', chainId: 8453, verifyingContract: requirements.asset as `0x${string}` },
      primaryType: 'TransferWithAuthorization',
      types: {
        TransferWithAuthorization: [
          { name: 'from', type: 'address' },
          { name: 'to', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'validAfter', type: 'uint256' },
          { name: 'validBefore', type: 'uint256' },
          { name: 'nonce', type: 'bytes32' },
        ],
      },
      message: {
        from: local.address,
        to: requirements.payTo as `0x${string}`,
        value: BigInt(payload.authorization.value),
        validAfter: BigInt(payload.authorization.validAfter),
        validBefore: BigInt(payload.authorization.validBefore),
        nonce: payload.authorization.nonce,
      },
    });
    expect(signedHash).toBe(expectedHash);
    expect(await recoverAddress({ hash: expectedHash, signature: payload.signature })).toBe(local.address);
  });

  it('preserves uint256 precision, nested values, and the original input', () => {
    const large = (1n << 256n) - 1n;
    const original = {
      domain: { chainId: 8453n },
      primaryType: 'Example',
      types: { Example: [{ name: 'values', type: 'uint256[]' }] },
      message: { values: [1n, large] },
    };
    const safe = toJsonSafeTypedData(original);
    expect(safe).toEqual({
      ...original,
      domain: { chainId: 8453 },
      message: { values: [1, large.toString()] },
    });
    expect(() => JSON.stringify(safe)).not.toThrow();
    expect(original.message.values[1]).toBe(large);
  });
});
