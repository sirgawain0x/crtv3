import {
  isAddress,
  keccak256,
  parseAbi,
  toBytes,
  zeroAddress,
  type Address,
} from 'viem';

/** Base B20 singleton B20Factory precompile (Base Mainnet & Base Sepolia). */
export const B20_FACTORY_ADDRESS =
  '0xB20f000000000000000000000000000000000000' as const;

/** Base B20 singleton PolicyRegistry precompile (Base Mainnet & Base Sepolia). */
export const B20_POLICY_REGISTRY_ADDRESS =
  '0x8453000000000000000000000000000000000002' as const;

/** PausableFeature enum ordinal from IB20 (TRANSFER = 0). */
export const PAUSABLE_FEATURE_TRANSFER = 0;

/** Canonical B20Constants policy scope hashes from base/base-std. */
export const TRANSFER_EXECUTOR_POLICY = keccak256(
  toBytes('TRANSFER_EXECUTOR_POLICY')
);
export const TRANSFER_SENDER_POLICY = keccak256(
  toBytes('TRANSFER_SENDER_POLICY')
);
export const TRANSFER_RECEIVER_POLICY = keccak256(
  toBytes('TRANSFER_RECEIVER_POLICY')
);

const B20_FACTORY_ABI = parseAbi([
  'function isB20(address token) view returns (bool)',
]);

const B20_PREFLIGHT_ABI = parseAbi([
  'function isPaused(uint8 feature) view returns (bool)',
  'function policyId(bytes32 scope) view returns (uint64)',
]);

const POLICY_REGISTRY_ABI = parseAbi([
  'function policyExists(uint64 policyId) view returns (bool)',
  'function isAuthorized(uint64 policyId, address account) view returns (bool)',
]);

export type B20WithdrawalPreflightErrorCode =
  | 'INVALID_RECIPIENT'
  | 'SELF_TRANSFER_BLOCKED'
  | 'TRANSFERS_PAUSED'
  | 'POLICY_MISSING'
  | 'EXECUTOR_UNAUTHORIZED'
  | 'SENDER_UNAUTHORIZED'
  | 'RECEIVER_UNAUTHORIZED'
  | 'PREFLIGHT_READ_ERROR';

export type B20WithdrawalPreflightResult =
  | {
      ok: true;
      isB20: boolean;
      executorPolicyId: bigint;
      senderPolicyId: bigint;
      receiverPolicyId: bigint;
    }
  | {
      ok: false;
      code: B20WithdrawalPreflightErrorCode;
      reason: string;
    };

export interface B20WithdrawalPreflightParams {
  publicClient: {
    multicall: (params: any) => Promise<any>;
  };
  tokenAddress: Address;
  /** The MeTokens Diamond contract executing `transfer(recipient, amount)` (both executor and sender). */
  diamondAddress: Address;
  /** The exact payout wallet address shown to the user. */
  recipient: Address;
}

/**
 * Verifies B20 on-chain transfer readiness before signing a `withdrawStock` transaction:
 *   1. Rejects zeroAddress and self-transfer to the token contract address.
 *   2. Calls Base's canonical `B20Factory.isB20(tokenAddress)` precompile to positively
 *      confirm whether the token is a B20 asset. Non-B20 legacy ERC-20 tokens bypass
 *      B20-only checks; RPC failures fail closed (`PREFLIGHT_READ_ERROR`).
 *   3. For confirmed B20 tokens, checks `isPaused(TRANSFER)` and `PolicyRegistry`
 *      (`policyExists` + `isAuthorized`) in Base's exact on-chain order:
 *      executor (Diamond) -> sender (Diamond) -> receiver (payout wallet).
 *
 * Intentionally performs ZERO price-oracle reads so direct stock exits remain available
 * regardless of market hours or stale feeds.
 */
export async function runB20WithdrawalPreflight({
  publicClient,
  tokenAddress,
  diamondAddress,
  recipient,
}: B20WithdrawalPreflightParams): Promise<B20WithdrawalPreflightResult> {
  if (!recipient || !isAddress(recipient) || recipient.toLowerCase() === zeroAddress) {
    return {
      ok: false,
      code: 'INVALID_RECIPIENT',
      reason: 'A valid non-zero payout wallet address is required to withdraw stock shares.',
    };
  }

  if (recipient.toLowerCase() === tokenAddress.toLowerCase()) {
    return {
      ok: false,
      code: 'SELF_TRANSFER_BLOCKED',
      reason:
        'Cannot withdraw tokenized stock shares to the token contract address itself.',
    };
  }

  try {
    // 1. Positively confirm token type via Base's canonical B20Factory.isB20(address)
    const [isB20Token] = (await publicClient.multicall({
      allowFailure: false,
      contracts: [
        {
          address: B20_FACTORY_ADDRESS,
          abi: B20_FACTORY_ABI,
          functionName: 'isB20',
          args: [tokenAddress],
        },
      ],
    })) as [boolean];

    if (!isB20Token) {
      return {
        ok: true,
        isB20: false,
        executorPolicyId: BigInt(0),
        senderPolicyId: BigInt(0),
        receiverPolicyId: BigInt(0),
      };
    }

    // 2. For confirmed B20 tokens, read transfer pause state and executor/sender/receiver policy IDs
    const [transferPaused, executorPolicyId, senderPolicyId, receiverPolicyId] =
      (await publicClient.multicall({
        allowFailure: false,
        contracts: [
          {
            address: tokenAddress,
            abi: B20_PREFLIGHT_ABI,
            functionName: 'isPaused',
            args: [PAUSABLE_FEATURE_TRANSFER],
          },
          {
            address: tokenAddress,
            abi: B20_PREFLIGHT_ABI,
            functionName: 'policyId',
            args: [TRANSFER_EXECUTOR_POLICY],
          },
          {
            address: tokenAddress,
            abi: B20_PREFLIGHT_ABI,
            functionName: 'policyId',
            args: [TRANSFER_SENDER_POLICY],
          },
          {
            address: tokenAddress,
            abi: B20_PREFLIGHT_ABI,
            functionName: 'policyId',
            args: [TRANSFER_RECEIVER_POLICY],
          },
        ],
      })) as [boolean, bigint, bigint, bigint];

    if (transferPaused) {
      return {
        ok: false,
        code: 'TRANSFERS_PAUSED',
        reason:
          'Transfers for this tokenized stock are temporarily paused (market halt or corporate action).',
      };
    }

    // 3. Check every active (non-zero) policy in Base's exact order: executor -> sender -> receiver
    const policyChecks: Array<{
      role: 'executor' | 'sender' | 'receiver';
      policyId: bigint;
      account: Address;
    }> = [];

    if (executorPolicyId > BigInt(0)) {
      policyChecks.push({
        role: 'executor',
        policyId: executorPolicyId,
        account: diamondAddress,
      });
    }
    if (senderPolicyId > BigInt(0)) {
      policyChecks.push({
        role: 'sender',
        policyId: senderPolicyId,
        account: diamondAddress,
      });
    }
    if (receiverPolicyId > BigInt(0)) {
      policyChecks.push({
        role: 'receiver',
        policyId: receiverPolicyId,
        account: recipient,
      });
    }

    if (policyChecks.length > 0) {
      const registryCalls = policyChecks.flatMap(({ policyId, account }) => [
        {
          address: B20_POLICY_REGISTRY_ADDRESS,
          abi: POLICY_REGISTRY_ABI,
          functionName: 'policyExists' as const,
          args: [policyId] as const,
        },
        {
          address: B20_POLICY_REGISTRY_ADDRESS,
          abi: POLICY_REGISTRY_ABI,
          functionName: 'isAuthorized' as const,
          args: [policyId, account] as const,
        },
      ]);

      const registryResults = (await publicClient.multicall({
        allowFailure: false,
        contracts: registryCalls,
      })) as boolean[];

      for (let i = 0; i < policyChecks.length; i++) {
        const exists = registryResults[i * 2];
        const authorized = registryResults[i * 2 + 1];
        const check = policyChecks[i];

        if (!exists) {
          return {
            ok: false,
            code: 'POLICY_MISSING',
            reason:
              'This tokenized stock references an unregistered transfer policy onchain.',
          };
        }

        if (!authorized) {
          if (check.role === 'executor') {
            return {
              ok: false,
              code: 'EXECUTOR_UNAUTHORIZED',
              reason:
                'The Stock Vault contract is not authorized as a transfer executor for this tokenized stock.',
            };
          }
          if (check.role === 'sender') {
            return {
              ok: false,
              code: 'SENDER_UNAUTHORIZED',
              reason:
                'The Stock Vault contract is not authorized to send this tokenized stock.',
            };
          }
          return {
            ok: false,
            code: 'RECEIVER_UNAUTHORIZED',
            reason: `Payout wallet ${recipient} is not authorized by this tokenized stock's transfer policy.`,
          };
        }
      }
    }

    return {
      ok: true,
      isB20: true,
      executorPolicyId,
      senderPolicyId,
      receiverPolicyId,
    };
  } catch (err) {
    return {
      ok: false,
      code: 'PREFLIGHT_READ_ERROR',
      reason:
        err instanceof Error
          ? `Could not verify B20 transfer eligibility onchain: ${err.message}`
          : 'Could not verify B20 transfer eligibility onchain.',
    };
  }
}
