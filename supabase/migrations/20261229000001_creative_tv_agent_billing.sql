-- Wallet-bound atomic usage quotas and CRTVAI order receipts for Creative TV
-- agent endpoints (/api/agent/creative-guide and /api/agent/creative-tv).
--
-- Browser/app callers receive a free starter allowance (default 3 advanced turns
-- per verified wallet) and pay $0.05 worth of CRTVAI per advanced turn after
-- that. FAQ / canned responses stay free. External/device x402 USDC routes are
-- unaffected.

CREATE TABLE IF NOT EXISTS public.creative_tv_agent_usage (
  wallet_address TEXT PRIMARY KEY
    CHECK (wallet_address ~ '^0x[a-f0-9]{40}$'),
  used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
  member BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.creative_tv_agent_orders (
  id UUID PRIMARY KEY,
  wallet_address TEXT NOT NULL
    CHECK (wallet_address ~ '^0x[a-f0-9]{40}$'),
  treasury TEXT NOT NULL
    CHECK (treasury ~ '^0x[a-f0-9]{40}$'),
  amount TEXT NOT NULL
    CHECK (amount ~ '^[1-9][0-9]*$'),
  start_block BIGINT NOT NULL CHECK (start_block >= 0),
  expires BIGINT NOT NULL CHECK (expires > 0),
  tx_log_key TEXT UNIQUE
    CHECK (tx_log_key IS NULL OR tx_log_key ~ '^0x[a-f0-9]{64}:[0-9]+$'),
  spent BOOLEAN NOT NULL DEFAULT FALSE,
  lease_id UUID,
  reserved_until TIMESTAMPTZ,
  request_route TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS creative_tv_agent_orders_available_idx
  ON public.creative_tv_agent_orders (wallet_address, spent, reserved_until)
  WHERE tx_log_key IS NOT NULL;

ALTER TABLE public.creative_tv_agent_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.creative_tv_agent_orders ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.creative_tv_agent_usage FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.creative_tv_agent_orders FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON TABLE public.creative_tv_agent_usage TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.creative_tv_agent_orders TO service_role;

CREATE OR REPLACE FUNCTION public.get_creative_tv_agent_entitlement(
  p_wallet_address TEXT,
  p_free_limit INTEGER DEFAULT 3
)
RETURNS TABLE (
  remaining_free INTEGER,
  available_credits INTEGER,
  is_member BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet TEXT := LOWER(TRIM(p_wallet_address));
  v_used INTEGER := 0;
  v_member BOOLEAN := FALSE;
  v_credits INTEGER := 0;
  v_limit INTEGER := GREATEST(0, COALESCE(p_free_limit, 3));
BEGIN
  IF v_wallet IS NULL OR v_wallet !~ '^0x[a-f0-9]{40}$' THEN
    RAISE EXCEPTION 'Invalid wallet address';
  END IF;

  SELECT u.used, u.member
    INTO v_used, v_member
    FROM public.creative_tv_agent_usage AS u
   WHERE u.wallet_address = v_wallet;

  v_used := COALESCE(v_used, 0);
  v_member := COALESCE(v_member, FALSE);

  SELECT COUNT(*)::INTEGER
    INTO v_credits
    FROM public.creative_tv_agent_orders AS o
   WHERE o.wallet_address = v_wallet
     AND o.tx_log_key IS NOT NULL
     AND o.spent = FALSE
     AND (o.reserved_until IS NULL OR o.reserved_until < NOW());

  RETURN QUERY
  SELECT
    CASE WHEN v_member THEN v_limit ELSE GREATEST(0, v_limit - v_used) END,
    v_credits,
    v_member;
END;
$$;

CREATE OR REPLACE FUNCTION public.reserve_creative_tv_agent_turn(
  p_wallet_address TEXT,
  p_route TEXT,
  p_free_limit INTEGER DEFAULT 3,
  p_lease_seconds INTEGER DEFAULT 120
)
RETURNS TABLE (
  granted BOOLEAN,
  source TEXT,
  remaining_free INTEGER,
  available_credits INTEGER,
  order_id UUID,
  lease_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet TEXT := LOWER(TRIM(p_wallet_address));
  v_limit INTEGER := GREATEST(0, COALESCE(p_free_limit, 3));
  v_lease_secs INTEGER := GREATEST(10, COALESCE(p_lease_seconds, 120));
  v_used INTEGER;
  v_member BOOLEAN;
  v_order_id UUID;
  v_lease_id UUID;
  v_credits INTEGER;
BEGIN
  IF v_wallet IS NULL OR v_wallet !~ '^0x[a-f0-9]{40}$' THEN
    RAISE EXCEPTION 'Invalid wallet address';
  END IF;

  INSERT INTO public.creative_tv_agent_usage (wallet_address, used, member)
  VALUES (v_wallet, 0, FALSE)
  ON CONFLICT (wallet_address) DO NOTHING;

  -- Serialize concurrent tabs/requests for the same verified wallet.
  SELECT u.used, u.member
    INTO v_used, v_member
    FROM public.creative_tv_agent_usage AS u
   WHERE u.wallet_address = v_wallet
   FOR UPDATE;

  IF v_member THEN
    SELECT COUNT(*)::INTEGER
      INTO v_credits
      FROM public.creative_tv_agent_orders AS o
     WHERE o.wallet_address = v_wallet
       AND o.tx_log_key IS NOT NULL
       AND o.spent = FALSE
       AND (o.reserved_until IS NULL OR o.reserved_until < NOW());

    RETURN QUERY SELECT TRUE, 'member'::TEXT, v_limit, v_credits, NULL::UUID, NULL::UUID;
    RETURN;
  END IF;

  IF v_used < v_limit THEN
    UPDATE public.creative_tv_agent_usage AS u
       SET used = u.used + 1,
           updated_at = NOW()
     WHERE u.wallet_address = v_wallet
     RETURNING u.used INTO v_used;

    SELECT COUNT(*)::INTEGER
      INTO v_credits
      FROM public.creative_tv_agent_orders AS o
     WHERE o.wallet_address = v_wallet
       AND o.tx_log_key IS NOT NULL
       AND o.spent = FALSE
       AND (o.reserved_until IS NULL OR o.reserved_until < NOW());

    RETURN QUERY SELECT TRUE, 'free'::TEXT, GREATEST(0, v_limit - v_used), v_credits, NULL::UUID, NULL::UUID;
    RETURN;
  END IF;

  SELECT o.id
    INTO v_order_id
    FROM public.creative_tv_agent_orders AS o
   WHERE o.wallet_address = v_wallet
     AND o.tx_log_key IS NOT NULL
     AND o.spent = FALSE
     AND (o.reserved_until IS NULL OR o.reserved_until < NOW())
   ORDER BY o.created_at ASC
   LIMIT 1
   FOR UPDATE SKIP LOCKED;

  IF v_order_id IS NOT NULL THEN
    v_lease_id := gen_random_uuid();

    UPDATE public.creative_tv_agent_orders AS o
       SET lease_id = v_lease_id,
           reserved_until = NOW() + make_interval(secs => v_lease_secs),
           request_route = p_route,
           updated_at = NOW()
     WHERE o.id = v_order_id;

    SELECT COUNT(*)::INTEGER
      INTO v_credits
      FROM public.creative_tv_agent_orders AS o
     WHERE o.wallet_address = v_wallet
       AND o.tx_log_key IS NOT NULL
       AND o.spent = FALSE
       AND (o.reserved_until IS NULL OR o.reserved_until < NOW());

    RETURN QUERY SELECT TRUE, 'credit'::TEXT, 0, v_credits, v_order_id, v_lease_id;
    RETURN;
  END IF;

  RETURN QUERY SELECT FALSE, 'none'::TEXT, 0, 0, NULL::UUID, NULL::UUID;
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_creative_tv_agent_turn(
  p_wallet_address TEXT,
  p_source TEXT,
  p_order_id UUID,
  p_lease_id UUID,
  p_succeeded BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet TEXT := LOWER(TRIM(p_wallet_address));
  v_rows INTEGER := 0;
BEGIN
  IF v_wallet IS NULL OR v_wallet !~ '^0x[a-f0-9]{40}$' THEN
    RAISE EXCEPTION 'Invalid wallet address';
  END IF;

  IF p_source = 'member' THEN
    RETURN TRUE;
  END IF;

  IF p_source = 'free' THEN
    IF NOT COALESCE(p_succeeded, FALSE) THEN
      UPDATE public.creative_tv_agent_usage AS u
         SET used = GREATEST(0, u.used - 1),
             updated_at = NOW()
       WHERE u.wallet_address = v_wallet;
    END IF;
    RETURN TRUE;
  END IF;

  IF p_source = 'credit' AND p_order_id IS NOT NULL AND p_lease_id IS NOT NULL THEN
    UPDATE public.creative_tv_agent_orders AS o
       SET spent = COALESCE(p_succeeded, FALSE),
           lease_id = NULL,
           reserved_until = NULL,
           updated_at = NOW()
     WHERE o.id = p_order_id
       AND o.wallet_address = v_wallet
       AND o.lease_id = p_lease_id;

    GET DIAGNOSTICS v_rows = ROW_COUNT;
    RETURN v_rows = 1;
  END IF;

  RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.get_creative_tv_agent_entitlement(TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reserve_creative_tv_agent_turn(TEXT, TEXT, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_creative_tv_agent_turn(TEXT, TEXT, UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_creative_tv_agent_entitlement(TEXT, INTEGER)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_creative_tv_agent_turn(TEXT, TEXT, INTEGER, INTEGER)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_creative_tv_agent_turn(TEXT, TEXT, UUID, UUID, BOOLEAN)
  TO service_role;
