import { afterEach, expect, it, vi } from 'vitest';
import { BOTID_DEEP_ANALYSIS_OPTIONS } from '@/lib/middleware/botIdGuard';

const { initBotId } = vi.hoisted(() => ({ initBotId: vi.fn() }));
vi.mock('botid/client/core', () => ({ initBotId }));
vi.mock('@/lib/predictions/reality-localstorage-security', () => ({
  runRealityLocalStorageSecurityMigration: vi.fn(),
}));

afterEach(() => {
  delete (globalThis as typeof globalThis & { __crtvBotIdInit?: boolean }).__crtvBotIdInit;
  vi.resetModules();
  vi.clearAllMocks();
});

it('attaches matching BotID proof to the clip catalog confirmation request', async () => {
  await import('./instrumentation-client');
  const routes = initBotId.mock.calls[0][0].protect;
  expect(routes.filter((route: { path: string; method: string }) =>
    route.path === '/api/video-assets/clips' && route.method === 'POST',
  )).toEqual([{
    path: '/api/video-assets/clips', method: 'POST',
    ...BOTID_DEEP_ANALYSIS_OPTIONS,
  }]);
});

it('registers Stock Vault waitlist and admin routes with BotID deep analysis', async () => {
  await import('./instrumentation-client');
  const routes = initBotId.mock.calls[0][0].protect;

  const expectedStockVaultRoutes = [
    { path: '/api/metokens/stock-vault/eligibility/request', method: 'POST' },
    { path: '/api/metokens/stock-vault/admin/invites', method: 'GET' },
    { path: '/api/metokens/stock-vault/admin/invites', method: 'POST' },
    { path: '/api/metokens/stock-vault/admin/invites', method: 'PATCH' },
  ];

  for (const expected of expectedStockVaultRoutes) {
    expect(
      routes.filter(
        (route: { path: string; method: string }) =>
          route.path === expected.path && route.method === expected.method,
      ),
    ).toEqual([{ ...expected, ...BOTID_DEEP_ANALYSIS_OPTIONS }]);
  }
});

it('registers autocomplete search routes once with BotID basic verification', async () => {
  await import('./instrumentation-client');
  const routes = initBotId.mock.calls[0][0].protect;

  for (const path of ['/api/search/videos', '/api/search/market', '/api/search/predictions']) {
    expect(
      routes.filter(
        (route: { path: string; method: string }) =>
          route.path === path && route.method === 'GET',
      ),
    ).toEqual([{ path, method: 'GET', advancedOptions: { checkLevel: 'basic' } }]);
  }
});
