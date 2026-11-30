import { getLensSdkEnvironment } from '@/lib/sdk/lens/create-client';
import { serverLogger } from '@/lib/utils/logger';
import type { Address } from 'viem';

export type LensMeResult = {
  /** Lowercased Lens account address. */
  address: Address;
  /** Local handle (without namespace). */
  handle: string | null;
  /** Raw avatar URI. */
  avatarUri: string | null;
  /** Owner or manager. */
  role: 'owner' | 'manager';
  /** App the token is bound to. */
  app: Address;
};

const ME_QUERY = `
  query Me {
    me {
      appLoggedIn
      loggedInAs {
        __typename
        ... on AccountOwned {
          account {
            address
            owner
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
            owner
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

export async function fetchLensMe(accessToken: string): Promise<LensMeResult | null> {
  const environment = getLensSdkEnvironment();
  const url = environment.backend;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
      ...(process.env.NEXT_PUBLIC_LENS_APP_ADDRESS ? { 'x-lens-app': process.env.NEXT_PUBLIC_LENS_APP_ADDRESS } : {}),
    },
    body: JSON.stringify({ query: ME_QUERY }),
  });

  if (!response.ok) {
    if (response.status === 401) {
      return null;
    }
    throw new Error(`Lens me query failed: ${response.status} ${response.statusText}`);
  }

  const json = await response.json();

  if (json.errors?.length) {
    const firstError = json.errors[0];
    const code = firstError.extensions?.code ?? firstError.message;
    if (
      code?.toString().toLowerCase().includes('unauthenticated') ||
      code?.toString().toLowerCase().includes('invalid') ||
      code?.toString().toLowerCase().includes('expired')
    ) {
      return null;
    }
    throw new Error(`Lens me query error: ${firstError.message}`);
  }

  const me = json.data?.me;
  if (!me?.loggedInAs) {
    return null;
  }

  const typename = me.loggedInAs.__typename;
  const account =
    typename === 'AccountManaged' ? me.loggedInAs.account : me.loggedInAs.account;
  if (!account?.address) {
    return null;
  }

  const rawUri = account.metadata?.picture?.raw?.uri;

  return {
    address: account.address.toLowerCase() as Address,
    app: me.appLoggedIn?.toLowerCase() as Address,
    handle: account.username?.localName ?? account.metadata?.name ?? null,
    avatarUri: typeof rawUri === 'string' ? rawUri : null,
    role: typename === 'AccountManaged' ? 'manager' : 'owner',
  };
}

/** Verifies the access token is for the expected Lens app. */
export function isLensAppMatch(result: LensMeResult): boolean {
  const expectedApp = process.env.NEXT_PUBLIC_LENS_APP_ADDRESS?.toLowerCase();
  if (!expectedApp) return true; // not configured, allow through
  return result.app.toLowerCase() === expectedApp;
}

/** Checks the access token is not stale and belongs to the configured app. */
export async function verifyLensAccessToken(accessToken: string): Promise<LensMeResult | null> {
  const me = await fetchLensMe(accessToken);
  if (!me) return null;
  if (!isLensAppMatch(me)) {
    serverLogger.warn('[verifyLensAccessToken] Lens app mismatch', {
      expected: process.env.NEXT_PUBLIC_LENS_APP_ADDRESS,
      actual: me.app,
    });
    return null;
  }
  return me;
}
