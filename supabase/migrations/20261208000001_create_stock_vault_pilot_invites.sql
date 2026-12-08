-- Supabase-backed waitlist and admin approval store for Stock Vault pilot access.
-- Controls Creative TV app/API exposure only; the Base Diamond authorizes vault
-- actions by MeToken ownership, and withdrawals/recovery remain ungated.

CREATE TABLE IF NOT EXISTS public.stock_vault_pilot_invites (
  privy_user_id TEXT CONSTRAINT stock_vault_pilot_invites_pkey PRIMARY KEY
    CHECK (privy_user_id ~ '^did:privy:[a-z0-9]+$'),
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'approved', 'rejected', 'revoked')),
  requested_country TEXT
    CHECK (requested_country IS NULL OR requested_country ~ '^[A-Z]{2}$'),
  wallet_address TEXT
    CHECK (wallet_address IS NULL OR wallet_address ~ '^0x[a-f0-9]{40}$'),
  me_token_address TEXT
    CHECK (me_token_address IS NULL OR me_token_address ~ '^0x[a-f0-9]{40}$'),
  note TEXT,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stock_vault_pilot_invites_status_created
  ON public.stock_vault_pilot_invites (status, created_at DESC);

ALTER TABLE public.stock_vault_pilot_invites ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.stock_vault_pilot_invites FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.stock_vault_pilot_invites TO service_role;

-- Atomic, race-safe waitlist registration: inserts a 'requested' row only when absent
-- (ON CONFLICT DO NOTHING) so repeat or concurrent requests can never overwrite an
-- admin's approved, rejected, or revoked decision.
CREATE OR REPLACE FUNCTION public.request_stock_vault_pilot_invite(
  p_privy_user_id TEXT,
  p_requested_country TEXT,
  p_wallet_address TEXT DEFAULT NULL,
  p_me_token_address TEXT DEFAULT NULL
)
RETURNS TABLE (
  privy_user_id TEXT,
  status TEXT,
  requested_country TEXT,
  wallet_address TEXT,
  me_token_address TEXT,
  created BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row_count INTEGER := 0;
  v_created BOOLEAN := FALSE;
BEGIN
  INSERT INTO public.stock_vault_pilot_invites (
    privy_user_id,
    status,
    requested_country,
    wallet_address,
    me_token_address,
    created_at,
    updated_at
  )
  VALUES (
    p_privy_user_id,
    'requested',
    UPPER(p_requested_country),
    CASE WHEN p_wallet_address IS NULL THEN NULL ELSE LOWER(p_wallet_address) END,
    CASE WHEN p_me_token_address IS NULL THEN NULL ELSE LOWER(p_me_token_address) END,
    NOW(),
    NOW()
  )
  ON CONFLICT ON CONSTRAINT stock_vault_pilot_invites_pkey DO NOTHING;

  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_created := v_row_count > 0;

  RETURN QUERY
  SELECT
    i.privy_user_id,
    i.status,
    i.requested_country,
    i.wallet_address,
    i.me_token_address,
    v_created
  FROM public.stock_vault_pilot_invites AS i
  WHERE i.privy_user_id = p_privy_user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.request_stock_vault_pilot_invite(TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_stock_vault_pilot_invite(TEXT, TEXT, TEXT, TEXT)
  TO service_role;
