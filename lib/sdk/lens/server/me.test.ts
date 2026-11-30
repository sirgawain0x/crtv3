import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifyLensAccessToken } from './me';

const appAddress = '0x1111111111111111111111111111111111111111';
const lensAccount = '0x2222222222222222222222222222222222222222';

function mockMe(appLoggedIn: string, role = 'AccountOwned') {
  const fetch = vi.fn().mockResolvedValue(Response.json({
    data: {
      me: {
        appLoggedIn,
        loggedInAs: { __typename: role, account: { address: lensAccount } },
      },
    },
  }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('verifyLensAccessToken', () => {
  it('accepts an owner or manager for the configured app', async () => {
    vi.stubEnv('NEXT_PUBLIC_LENS_APP_ADDRESS', appAddress);
    mockMe(appAddress);
    await expect(verifyLensAccessToken('session-token')).resolves.toMatchObject({
      address: lensAccount,
      role: 'owner',
    });

    mockMe(appAddress, 'AccountManaged');
    await expect(verifyLensAccessToken('session-token')).resolves.toMatchObject({
      address: lensAccount,
      role: 'manager',
    });
  });

  it('rejects a different app or a non-account role', async () => {
    vi.stubEnv('NEXT_PUBLIC_LENS_APP_ADDRESS', appAddress);
    mockMe(lensAccount);
    await expect(verifyLensAccessToken('session-token')).resolves.toBeNull();

    mockMe(appAddress, 'OnboardingUser');
    await expect(verifyLensAccessToken('session-token')).resolves.toBeNull();
  });

  it('requires the Lens app to be configured', async () => {
    vi.stubEnv('NEXT_PUBLIC_LENS_APP_ADDRESS', '');
    const fetch = mockMe(appAddress);
    await expect(verifyLensAccessToken('session-token')).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
