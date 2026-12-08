import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SQL_PATH = path.join(
  __dirname,
  '20261208000001_create_stock_vault_pilot_invites.sql'
);

const VALID_DID = 'did:privy:cmqs5tgfd00a20ck1xy2mfhcp';
const WALLET_A = '0xAbCdEf1234567890aBcDeF1234567890AbCdEf12';
const WALLET_B = '0x1111111111111111111111111111111111111111';
const METOKEN_A = '0x9999999999999999999999999999999999999999';
const ADMIN_ADDR = '0x1fde40a4046eda0ca0539dd6c77abf8933b94260';

describe('20261208000001_create_stock_vault_pilot_invites.sql', () => {
  const sql = readFileSync(SQL_PATH, 'utf8');
  const db = new PGlite();

  beforeAll(async () => {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
    `);
    await db.exec(sql);
  }, 30_000);

  afterAll(async () => {
    await db.close();
  });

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
    expect(sql).toMatch(
      /ON CONFLICT ON CONSTRAINT stock_vault_pilot_invites_pkey DO NOTHING;/i
    );
  });

  it('executes request_stock_vault_pilot_invite in Postgres, deduplicates, and preserves admin decisions', async () => {
    await db.exec('SET ROLE service_role');
    try {
      const first = await db.query<{
        privy_user_id: string;
        status: string;
        requested_country: string;
        wallet_address: string | null;
        me_token_address: string | null;
        created: boolean;
      }>(
        `SELECT * FROM public.request_stock_vault_pilot_invite($1, $2, $3, $4)`,
        [VALID_DID, 'gb', WALLET_A, METOKEN_A]
      );
      expect(first.rows).toEqual([
        {
          privy_user_id: VALID_DID,
          status: 'requested',
          requested_country: 'GB',
          wallet_address: WALLET_A.toLowerCase(),
          me_token_address: METOKEN_A.toLowerCase(),
          created: true,
        },
      ]);

      // Repeat call should return created=false and keep original attributes.
      const repeat = await db.query<{
        privy_user_id: string;
        status: string;
        requested_country: string;
        wallet_address: string | null;
        me_token_address: string | null;
        created: boolean;
      }>(
        `SELECT * FROM public.request_stock_vault_pilot_invite($1, $2, $3, $4)`,
        [VALID_DID, 'ca', WALLET_B, null]
      );
      expect(repeat.rows).toEqual([
        {
          privy_user_id: VALID_DID,
          status: 'requested',
          requested_country: 'GB',
          wallet_address: WALLET_A.toLowerCase(),
          me_token_address: METOKEN_A.toLowerCase(),
          created: false,
        },
      ]);

      // Admin revokes, rejects, or approves -> repeat requests never overwrite status or audit metadata.
      for (const adminStatus of ['revoked', 'rejected', 'approved'] as const) {
        const note = `Decision: ${adminStatus}`;
        const updated = await db.query<{ reviewed_at: Date }>(
          `UPDATE public.stock_vault_pilot_invites
             SET status = $2, reviewed_by = $3, reviewed_at = '2026-12-08T01:02:03Z', note = $4
           WHERE privy_user_id = $1
           RETURNING reviewed_at`,
          [VALID_DID, adminStatus, ADMIN_ADDR, note]
        );
        expect(updated.rows).toHaveLength(1);

        const afterResubmit = await db.query<{
          privy_user_id: string;
          status: string;
          created: boolean;
        }>(
          `SELECT privy_user_id, status, created
           FROM public.request_stock_vault_pilot_invite($1, $2, $3, $4)`,
          [VALID_DID, 'de', WALLET_B, null]
        );
        expect(afterResubmit.rows).toEqual([
          {
            privy_user_id: VALID_DID,
            status: adminStatus,
            created: false,
          },
        ]);

        const stored = await db.query<{
          status: string;
          reviewed_by: string;
          note: string;
          reviewed_at: Date;
        }>(
          `SELECT status, reviewed_by, note, reviewed_at
           FROM public.stock_vault_pilot_invites
           WHERE privy_user_id = $1`,
          [VALID_DID]
        );
        expect(stored.rows).toEqual([
          {
            status: adminStatus,
            reviewed_by: ADMIN_ADDR,
            note,
            reviewed_at: updated.rows[0].reviewed_at,
          },
        ]);
      }
    } finally {
      await db.exec('RESET ROLE');
    }
  });

  it('enforces CHECK constraints for Privy DID format, status, and country codes', async () => {
    await db.exec('SET ROLE service_role');
    try {
      await expect(
        db.query(
          `SELECT * FROM public.request_stock_vault_pilot_invite($1, $2, NULL, NULL)`,
          ['invalid-did', 'GB']
        )
      ).rejects.toThrow(/check constraint/i);

      await expect(
        db.query(
          `SELECT * FROM public.request_stock_vault_pilot_invite($1, $2, NULL, NULL)`,
          ['did:privy:anothervalid123', 'GBR']
        )
      ).rejects.toThrow(/check constraint/i);

      await expect(
        db.query(
          `INSERT INTO public.stock_vault_pilot_invites (privy_user_id, status) VALUES ($1, $2)`,
          ['did:privy:anothervalid123', 'pending']
        )
      ).rejects.toThrow(/check constraint/i);
    } finally {
      await db.exec('RESET ROLE');
    }
  });

  it('denies table and RPC access to anon and authenticated roles', async () => {
    for (const role of ['anon', 'authenticated'] as const) {
      await db.exec(`SET ROLE ${role}`);
      try {
        await expect(
          db.query('SELECT * FROM public.stock_vault_pilot_invites')
        ).rejects.toThrow(/permission denied/i);

        await expect(
          db.query(
            'SELECT * FROM public.request_stock_vault_pilot_invite($1, $2, NULL, NULL)',
            ['did:privy:rolecheck123', 'GB']
          )
        ).rejects.toThrow(/permission denied/i);
      } finally {
        await db.exec('RESET ROLE');
      }
    }
  });
});
