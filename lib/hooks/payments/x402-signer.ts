import type { LocalAccount } from 'viem/accounts';
import { toJsonSafeTypedData } from '../../wallet/json-safe-typed-data';

/** Keep the funding EOA and its signing behavior; normalize only EIP-712 data at Privy's JSON-RPC boundary. */
export function createJsonSafeX402Signer(signer: LocalAccount): LocalAccount {
  return {
    ...signer,
    signTypedData: (typedData) => signer.signTypedData(toJsonSafeTypedData(typedData)),
  };
}
