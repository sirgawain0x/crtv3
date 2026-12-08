import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SQL_PATH = path.join(
  __dirname,
  '20261208000001_create_stock_vault_pilot_invites.sql'
);

describe('20261208000001_create_stock_vault_pilot_invites.sql', () => {
  const sql = readFileSync(SQL_PATH, 'utf8');

  it('enables RLS and revokes anon/authenticated/public access on table and RPC', () => {
    expect(sql).toMatch(
      /ALTER TABLE public\.stock_vault_pilot_invites ENABLE ROW LEVEL SECURITY;/i
    );
    expect(sql).toMatch(
      /REVOKE ALL ON TABLE public\.stock_vault_pilot_invites FROM PUBLIC, anon, authenticated;/i
    );
    expect(sql).toMatch(
      /GRANT SELECT, INSERT, UPDATE ON TABLE public\.stock_vault_pilot_invites TO service_role;/i
    );
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.request_stock_vault_pilot_invite\(TEXT, TEXT, TEXT, TEXT\)\s+FROM PUBLIC, anon, authenticated;/i
    );
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.request_stock_vault_pilot_invite\(TEXT, TEXT, TEXT, TEXT\)\s+TO service_role;/i
    );
  });

  it('enforces Privy DID format, valid statuses, and non-overwriting ON CONFLICT DO NOTHING', () => {
    expect(sql).toContain("privy_user_id ~ '^did:privy:[a-z0-9]+$'");
    expect(sql).toContain(
      "status IN ('requested', 'approved', 'rejected', 'revoked')"
    );
    expect(sql).toMatch(/ON CONFLICT \(privy_user_id\) DO NOTHING;/i);
  });
});
