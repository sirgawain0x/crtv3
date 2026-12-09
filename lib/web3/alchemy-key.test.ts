import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAlchemyTransport, isAlchemyConfigured } from './alchemy-key';

const KEY_VARS = [
  'NEXT_PUBLIC_ALCHEMY_API_KEY',
  'ALCHEMY_API_KEY',
  'BASE_ALCHEMY_API_KEY',
] as const;

function clearKeys() {
  for (const name of KEY_VARS) vi.stubEnv(name, '');
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('getAlchemyTransport', () => {
  it('builds a transport without throwing when no key is configured', () => {
    clearKeys();
    expect(isAlchemyConfigured()).toBe(false);
    expect(() => getAlchemyTransport()).not.toThrow();
    expect(typeof getAlchemyTransport()).toBe('function');
  });

  it('prefers the configured key when present', () => {
    clearKeys();
    vi.stubEnv('NEXT_PUBLIC_ALCHEMY_API_KEY', 'test-key');
    expect(isAlchemyConfigured()).toBe(true);
    expect(() => getAlchemyTransport()).not.toThrow();
  });
});
