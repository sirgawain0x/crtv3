import { PublicClient, type SessionClient } from '@lens-protocol/client';
import { evmAddress, type EvmAddress } from '@lens-protocol/types';
import { getLensSdkEnvironment } from '@/lib/sdk/lens/create-client';
import type { WalletClient, Address } from 'viem';

export type LensAvailableAccount = {
  address: Address;
  handle: string | null;
  avatarUri: string | null;
  name: string | null;
  role: 'owner' | 'manager';
  canExecuteTransactions?: boolean;
};

const APP_ADDRESS = (): EvmAddress | undefined => {
  const raw = process.env.NEXT_PUBLIC_LENS_APP_ADDRESS;
  return raw ? evmAddress(raw) : undefined;
};

const ACCOUNTS_AVAILABLE_QUERY = `
  query AccountsAvailable($request: AccountsAvailableRequest!) {
    accountsAvailable(request: $request) {
      items {
        __typename
        ... on AccountOwned {
          account {
            address
            metadata {
              name
              picture {
                raw {
                  uri
                }
              }
            }
            username {
              localName
            }
          }
        }
        ... on AccountManaged {
          account {
            address
            metadata {
              name
              picture {
                raw {
                  uri
                }
              }
            }
            username {
              localName
            }
          }
          permissions {
            canExecuteTransactions
          }
        }
      }
    }
  }
`;

export async function fetchAvailableLensAccounts(
  signerAddress: Address,
): Promise<LensAvailableAccount[]> {
  const environment = getLensSdkEnvironment();
  const response = await fetch(environment.backend, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(process.env.NEXT_PUBLIC_LENS_API_KEY
        ? { 'x-lens-app': process.env.NEXT_PUBLIC_LENS_API_KEY }
        : {}),
    },
    body: JSON.stringify({
      query: ACCOUNTS_AVAILABLE_QUERY,
      variables: {
        request: {
          managedBy: signerAddress,
          includeOwned: true,
        },
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`accountsAvailable query failed: ${response.status}`);
  }

  const json = await response.json();
  if (json.errors?.length) {
    throw new Error(json.errors[0].message);
  }

  const items = json.data?.accountsAvailable?.items ?? [];

  return items.map((item: any): LensAvailableAccount => {
    const account = item?.account ?? {};
    const rawUri = account.metadata?.picture?.raw?.uri;
    const role = item?.__typename === 'AccountManaged' ? 'manager' : 'owner';
    return {
      address: account.address?.toLowerCase() ?? '',
      handle: account.username?.localName ?? account.metadata?.name ?? null,
      avatarUri: typeof rawUri === 'string' ? rawUri : null,
      name: account.metadata?.name ?? null,
      role,
      canExecuteTransactions:
        role === 'owner' ? true : item?.permissions?.canExecuteTransactions ?? false,
    };
  });
}

async function signChallengeMessage(
  signer: WalletClient,
  account: Address,
  message: string,
): Promise<`0x${string}`> {
  if (signer.request) {
    const signature = await signer.request({
      method: 'personal_sign',
      params: [message, account] as unknown as [string, Address],
    } as any);

    if (signature && typeof signature === 'string') {
      return signature as `0x${string}`;
    }
  }

  // Fallback to viem signMessage if request method is not available.
  if (signer.signMessage) {
    return signer.signMessage({
      account,
      message,
    });
  }

  throw new Error('Signer cannot sign messages');
}

export async function authenticateLensAccountOwner(
  signer: WalletClient,
  accountAddress: Address,
  ownerAddress: Address,
): Promise<SessionClient> {
  const app = APP_ADDRESS();
  const publicClient = PublicClient.create({ environment: getLensSdkEnvironment() });

  const challengeResult = await publicClient.challenge({
    accountOwner: {
      account: evmAddress(accountAddress),
      owner: evmAddress(ownerAddress),
      ...(app ? { app } : {}),
    },
  });

  if (challengeResult.isErr()) {
    throw new Error(challengeResult.error.message);
  }

  const { id, text } = challengeResult.value;
  const signature = await signChallengeMessage(signer, ownerAddress, text);

  const authResult = await publicClient.authenticate({ id, signature });
  if (authResult.isErr()) {
    throw new Error(authResult.error.message);
  }

  return authResult.value;
}

export async function authenticateLensAccountManager(
  signer: WalletClient,
  accountAddress: Address,
  managerAddress: Address,
): Promise<SessionClient> {
  const app = APP_ADDRESS();
  const publicClient = PublicClient.create({ environment: getLensSdkEnvironment() });

  const challengeResult = await publicClient.challenge({
    accountManager: {
      account: evmAddress(accountAddress),
      manager: evmAddress(managerAddress),
      ...(app ? { app } : {}),
    },
  });

  if (challengeResult.isErr()) {
    throw new Error(challengeResult.error.message);
  }

  const { id, text } = challengeResult.value;
  const signature = await signChallengeMessage(signer, managerAddress, text);

  const authResult = await publicClient.authenticate({ id, signature });
  if (authResult.isErr()) {
    throw new Error(authResult.error.message);
  }

  return authResult.value;
}

export async function authenticateLensAccount(
  signer: WalletClient,
  account: LensAvailableAccount,
): Promise<SessionClient> {
  const signerAddress = await signer.getAddresses().then((a) => a[0]);
  if (!signerAddress) throw new Error('Cannot determine signer address');

  if (account.role === 'owner') {
    return authenticateLensAccountOwner(signer, account.address, signerAddress);
  }
  return authenticateLensAccountManager(signer, account.address, signerAddress);
}

export async function isValidLensSession(session: SessionClient): Promise<boolean> {
  try {
    const user = session.getAuthenticatedUser();
    return user.isOk();
  } catch {
    return false;
  }
}

export async function getLensSessionAccessToken(session: SessionClient): Promise<string | null> {
  try {
    const credentials = session.getCredentials().unwrapOr(null);
    return credentials?.accessToken ?? null;
  } catch {
    return null;
  }
}
