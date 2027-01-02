-- Wallet-bound atomic usage quotas, CRTVAI order receipts, and idempotent turn
-- ledger for Creative TV agent endpoints (/api/agent/creative-guide and
-- /api/agent/creative-tv).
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
  submission_state TEXT NOT NULL DEFAULT 'quoted'
    CHECK (submission_state IN ('quoted', 'submitting', 'verified', 'expired')),
  submission_token UUID,
  submission_lease_until TIMESTAMPTZ,
  lease_id UUID,
  reserved_until TIMESTAMPTZ,
  request_route TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS creative_tv_agent_orders_available_idx
  ON public.creative_tv_agent_orders (wallet_address, spent, reserved_until)
  WHERE tx_log_key IS NOT NULL;

-- Enforce at most ONE active submitting checkout per wallet at the database layer.
CREATE UNIQUE INDEX IF NOT EXISTS creative_tv_agent_orders_one_submitting_per_wallet_idx
  ON public.creative_tv_agent_orders (wallet_address)
  WHERE submission_state = 'submitting' AND tx_log_key IS NULL;

CREATE TABLE IF NOT EXISTS public.creative_tv_agent_turns (
  turn_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_address TEXT NOT NULL
    CHECK (wallet_address ~ '^0x[a-f0-9]{40}$'),
  route TEXT NOT NULL,
  source TEXT NOT NULL
    CHECK (source IN ('member', 'free', 'credit')),
  order_id UUID REFERENCES public.creative_tv_agent_orders(id),
  lease_id UUID,
  status TEXT NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved', 'succeeded', 'failed', 'expired')),
  reserved_until TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finalized_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS creative_tv_agent_turns_active_idx
  ON public.creative_tv_agent_turns (wallet_address, reserved_until)
  WHERE status = 'reserved';

ALTER TABLE public.creative_tv_agent_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.creative_tv_agent_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.creative_tv_agent_turns ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.creative_tv_agent_usage FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.creative_tv_agent_orders FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.creative_tv_agent_turns FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON TABLE public.creative_tv_agent_usage TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.creative_tv_agent_orders TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.creative_tv_agent_turns TO service_role;

-- Reconciles any reserved turns whose lease expired (e.g. crashed process or
-- dropped streaming connection before finalize ran). Safe to call repeatedly.
CREATE OR REPLACE FUNCTION public.reconcile_expired_creative_tv_agent_turns(
  p_wallet_address TEXT DEFAULT NULL
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet TEXT := CASE
    WHEN p_wallet_address IS NULL OR TRIM(p_wallet_address) = '' THEN NULL
    ELSE LOWER(TRIM(p_wallet_address))
  END;
  v_reconciled INTEGER := 0;
  v_rec RECORD;
BEGIN
  IF v_wallet IS NOT NULL AND v_wallet !~ '^0x[a-f0-9]{40}$' THEN
    RAISE EXCEPTION 'Invalid wallet address';
  END IF;

  IF v_wallet IS NOT NULL THEN
    PERFORM 1
      FROM public.creative_tv_agent_usage AS u
     WHERE u.wallet_address = v_wallet
     FOR UPDATE;
  END IF;

  FOR v_rec IN
    SELECT t.turn_id, t.wallet_address, t.source, t.order_id, t.lease_id
      FROM public.creative_tv_agent_turns AS t
     WHERE t.status = 'reserved'
       AND t.reserved_until < NOW()
       AND (v_wallet IS NULL OR t.wallet_address = v_wallet)
     ORDER BY t.created_at ASC
     FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.creative_tv_agent_turns AS t
       SET status = 'expired',
           finalized_at = NOW()
     WHERE t.turn_id = v_rec.turn_id;

    IF v_rec.source = 'free' THEN
      UPDATE public.creative_tv_agent_usage AS u
         SET used = GREATEST(0, u.used - 1),
             updated_at = NOW()
       WHERE u.wallet_address = v_rec.wallet_address;
    ELSIF v_rec.source = 'credit' AND v_rec.order_id IS NOT NULL AND v_rec.lease_id IS NOT NULL THEN
      UPDATE public.creative_tv_agent_orders AS o
         SET lease_id = NULL,
             reserved_until = NULL,
             updated_at = NOW()
       WHERE o.id = v_rec.order_id
         AND o.wallet_address = v_rec.wallet_address
         AND o.lease_id = v_rec.lease_id
         AND o.spent = FALSE;
    END IF;

    v_reconciled := v_reconciled + 1;
  END LOOP;

  RETURN v_reconciled;
END;
$$;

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

  PERFORM public.reconcile_expired_creative_tv_agent_turns(v_wallet);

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
  turn_id UUID,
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
  v_reserved_until TIMESTAMPTZ := NOW() + make_interval(secs => v_lease_secs);
  v_used INTEGER;
  v_member BOOLEAN;
  v_order_id UUID;
  v_lease_id UUID;
  v_turn_id UUID;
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

  -- Reclaim any expired free/credit reservations before evaluating entitlement.
  PERFORM public.reconcile_expired_creative_tv_agent_turns(v_wallet);

  SELECT u.used, u.member
    INTO v_used, v_member
    FROM public.creative_tv_agent_usage AS u
   WHERE u.wallet_address = v_wallet;

  IF v_member THEN
    INSERT INTO public.creative_tv_agent_turns
      (wallet_address, route, source, order_id, lease_id, status, reserved_until)
    VALUES
      (v_wallet, COALESCE(p_route, 'unknown'), 'member', NULL, NULL, 'reserved', v_reserved_until)
    RETURNING creative_tv_agent_turns.turn_id INTO v_turn_id;

    SELECT COUNT(*)::INTEGER
      INTO v_credits
      FROM public.creative_tv_agent_orders AS o
     WHERE o.wallet_address = v_wallet
       AND o.tx_log_key IS NOT NULL
       AND o.spent = FALSE
       AND (o.reserved_until IS NULL OR o.reserved_until < NOW());

    RETURN QUERY SELECT TRUE, 'member'::TEXT, v_limit, v_credits, v_turn_id, NULL::UUID, NULL::UUID;
    RETURN;
  END IF;

  IF v_used < v_limit THEN
    UPDATE public.creative_tv_agent_usage AS u
       SET used = u.used + 1,
           updated_at = NOW()
     WHERE u.wallet_address = v_wallet
     RETURNING u.used INTO v_used;

    INSERT INTO public.creative_tv_agent_turns
      (wallet_address, route, source, order_id, lease_id, status, reserved_until)
    VALUES
      (v_wallet, COALESCE(p_route, 'unknown'), 'free', NULL, NULL, 'reserved', v_reserved_until)
    RETURNING creative_tv_agent_turns.turn_id INTO v_turn_id;

    SELECT COUNT(*)::INTEGER
      INTO v_credits
      FROM public.creative_tv_agent_orders AS o
     WHERE o.wallet_address = v_wallet
       AND o.tx_log_key IS NOT NULL
       AND o.spent = FALSE
       AND (o.reserved_until IS NULL OR o.reserved_until < NOW());

    RETURN QUERY SELECT TRUE, 'free'::TEXT, GREATEST(0, v_limit - v_used), v_credits, v_turn_id, NULL::UUID, NULL::UUID;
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
           reserved_until = v_reserved_until,
           request_route = p_route,
           updated_at = NOW()
     WHERE o.id = v_order_id;

    INSERT INTO public.creative_tv_agent_turns
      (wallet_address, route, source, order_id, lease_id, status, reserved_until)
    VALUES
      (v_wallet, COALESCE(p_route, 'unknown'), 'credit', v_order_id, v_lease_id, 'reserved', v_reserved_until)
    RETURNING creative_tv_agent_turns.turn_id INTO v_turn_id;

    SELECT COUNT(*)::INTEGER
      INTO v_credits
      FROM public.creative_tv_agent_orders AS o
     WHERE o.wallet_address = v_wallet
       AND o.tx_log_key IS NOT NULL
       AND o.spent = FALSE
       AND (o.reserved_until IS NULL OR o.reserved_until < NOW());

    RETURN QUERY SELECT TRUE, 'credit'::TEXT, 0, v_credits, v_turn_id, v_order_id, v_lease_id;
    RETURN;
  END IF;

  RETURN QUERY SELECT FALSE, 'none'::TEXT, 0, 0, NULL::UUID, NULL::UUID, NULL::UUID;
END;
$$;

-- Idempotent turn finalization keyed by unique turn_id.
-- Repeating finalize with the same or opposite outcome never double-refunds or
-- double-spends once the turn has moved out of 'reserved'.
CREATE OR REPLACE FUNCTION public.finalize_creative_tv_agent_turn(
  p_wallet_address TEXT,
  p_turn_id UUID,
  p_succeeded BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet TEXT := LOWER(TRIM(p_wallet_address));
  v_succeeded BOOLEAN := COALESCE(p_succeeded, FALSE);
  v_turn RECORD;
BEGIN
  IF v_wallet IS NULL OR v_wallet !~ '^0x[a-f0-9]{40}$' THEN
    RAISE EXCEPTION 'Invalid wallet address';
  END IF;

  IF p_turn_id IS NULL THEN
    RETURN FALSE;
  END IF;

  PERFORM 1
    FROM public.creative_tv_agent_usage AS u
   WHERE u.wallet_address = v_wallet
   FOR UPDATE;

  SELECT t.turn_id, t.source, t.order_id, t.lease_id, t.status
    INTO v_turn
    FROM public.creative_tv_agent_turns AS t
   WHERE t.turn_id = p_turn_id
     AND t.wallet_address = v_wallet
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF v_turn.status = 'expired' THEN
    RETURN FALSE;
  END IF;

  IF v_turn.status <> 'reserved' THEN
    RETURN (v_turn.status = 'succeeded') = v_succeeded;
  END IF;

  UPDATE public.creative_tv_agent_turns AS t
     SET status = CASE WHEN v_succeeded THEN 'succeeded' ELSE 'failed' END,
         finalized_at = NOW()
   WHERE t.turn_id = p_turn_id;

  IF v_turn.source = 'free' AND NOT v_succeeded THEN
    UPDATE public.creative_tv_agent_usage AS u
       SET used = GREATEST(0, u.used - 1),
           updated_at = NOW()
     WHERE u.wallet_address = v_wallet;
  ELSIF v_turn.source = 'credit' AND v_turn.order_id IS NOT NULL AND v_turn.lease_id IS NOT NULL THEN
    UPDATE public.creative_tv_agent_orders AS o
       SET spent = v_succeeded,
           lease_id = NULL,
           reserved_until = NULL,
           updated_at = NOW()
     WHERE o.id = v_turn.order_id
       AND o.wallet_address = v_wallet
       AND o.lease_id = v_turn.lease_id;
  END IF;

  RETURN TRUE;
END;
$$;

-- Extends an active (non-expired, still-reserved) turn lease and any linked
-- CRTVAI credit order lease so long-running turns never lose exclusivity.
CREATE OR REPLACE FUNCTION public.renew_creative_tv_agent_turn_lease(
  p_wallet_address TEXT,
  p_turn_id UUID,
  p_extend_seconds INTEGER DEFAULT 60
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet TEXT := LOWER(TRIM(p_wallet_address));
  v_extend INTEGER := GREATEST(15, LEAST(COALESCE(p_extend_seconds, 60), 180));
  v_new_until TIMESTAMPTZ := NOW() + make_interval(secs => v_extend);
  v_turn RECORD;
BEGIN
  IF v_wallet IS NULL OR v_wallet !~ '^0x[a-f0-9]{40}$' THEN
    RAISE EXCEPTION 'Invalid wallet address';
  END IF;

  IF p_turn_id IS NULL THEN
    RETURN FALSE;
  END IF;

  PERFORM 1
    FROM public.creative_tv_agent_usage AS u
   WHERE u.wallet_address = v_wallet
   FOR UPDATE;

  SELECT t.turn_id, t.source, t.order_id, t.lease_id, t.status, t.reserved_until
    INTO v_turn
    FROM public.creative_tv_agent_turns AS t
   WHERE t.turn_id = p_turn_id
     AND t.wallet_address = v_wallet
   FOR UPDATE;

  IF NOT FOUND OR v_turn.status <> 'reserved' OR v_turn.reserved_until < NOW() THEN
    RETURN FALSE;
  END IF;

  UPDATE public.creative_tv_agent_turns AS t
     SET reserved_until = v_new_until
   WHERE t.turn_id = p_turn_id;

  IF v_turn.source = 'credit' AND v_turn.order_id IS NOT NULL AND v_turn.lease_id IS NOT NULL THEN
    UPDATE public.creative_tv_agent_orders AS o
       SET reserved_until = v_new_until,
           updated_at = NOW()
     WHERE o.id = v_turn.order_id
       AND o.wallet_address = v_wallet
       AND o.lease_id = v_turn.lease_id
       AND o.spent = FALSE;
  END IF;

  RETURN TRUE;
END;
$$;

-- Atomically claims exclusive permission for a wallet to submit ONE CRTVAI
-- order payment. Serializes concurrent tabs/devices via row lock on
-- creative_tv_agent_usage plus the partial unique index on creative_tv_agent_orders.
CREATE OR REPLACE FUNCTION public.claim_creative_tv_agent_order_submission(
  p_wallet_address TEXT,
  p_order_id UUID,
  p_now_epoch BIGINT DEFAULT NULL
)
RETURNS TABLE (
  claimed BOOLEAN,
  active_order_id UUID,
  active_state TEXT,
  submission_token UUID,
  reason TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet TEXT := LOWER(TRIM(p_wallet_address));
  v_now BIGINT := COALESCE(p_now_epoch, EXTRACT(EPOCH FROM NOW())::BIGINT);
  v_active_id UUID;
  v_order RECORD;
  v_token UUID;
BEGIN
  IF v_wallet IS NULL OR v_wallet !~ '^0x[a-f0-9]{40}$' THEN
    RAISE EXCEPTION 'Invalid wallet address';
  END IF;

  IF p_order_id IS NULL THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, 'not_found'::TEXT, NULL::UUID, 'order_not_found'::TEXT;
    RETURN;
  END IF;

  INSERT INTO public.creative_tv_agent_usage (wallet_address, used, member)
  VALUES (v_wallet, 0, FALSE)
  ON CONFLICT (wallet_address) DO NOTHING;

  -- Serialize simultaneous checkout attempts across tabs/devices for this wallet.
  PERFORM 1
    FROM public.creative_tv_agent_usage AS u
   WHERE u.wallet_address = v_wallet
   FOR UPDATE;

  -- Release expired unpaid submitting orders past the 825s grace window.
  UPDATE public.creative_tv_agent_orders AS o
     SET submission_state = 'expired',
         submission_token = NULL,
         submission_lease_until = NULL,
         updated_at = NOW()
   WHERE o.wallet_address = v_wallet
     AND o.submission_state = 'submitting'
     AND o.tx_log_key IS NULL
     AND (o.expires + 825) < v_now;

  SELECT o.id
    INTO v_active_id
    FROM public.creative_tv_agent_orders AS o
   WHERE o.wallet_address = v_wallet
     AND o.submission_state = 'submitting'
     AND o.tx_log_key IS NULL
   LIMIT 1;

  IF v_active_id IS NOT NULL THEN
    RETURN QUERY SELECT
      FALSE,
      v_active_id,
      'submitting'::TEXT,
      NULL::UUID,
      CASE WHEN v_active_id = p_order_id THEN 'already_submitting'::TEXT ELSE 'another_submission_active'::TEXT END;
    RETURN;
  END IF;

  -- Do not allow a new payment if this wallet already has a verified unspent credit.
  IF EXISTS (
    SELECT 1
      FROM public.creative_tv_agent_orders AS o
     WHERE o.wallet_address = v_wallet
       AND o.tx_log_key IS NOT NULL
       AND o.spent = FALSE
       AND (o.reserved_until IS NULL OR o.reserved_until < NOW())
  ) THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, 'has_credit'::TEXT, NULL::UUID, 'already_has_credit'::TEXT;
    RETURN;
  END IF;

  SELECT o.id, o.tx_log_key, o.expires, o.submission_state
    INTO v_order
    FROM public.creative_tv_agent_orders AS o
   WHERE o.id = p_order_id
     AND o.wallet_address = v_wallet
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, 'not_found'::TEXT, NULL::UUID, 'order_not_found'::TEXT;
    RETURN;
  END IF;

  IF v_order.tx_log_key IS NOT NULL THEN
    RETURN QUERY SELECT FALSE, v_order.id, 'verified'::TEXT, NULL::UUID, 'already_verified'::TEXT;
    RETURN;
  END IF;

  IF v_order.expires < v_now THEN
    UPDATE public.creative_tv_agent_orders AS o
       SET submission_state = 'expired',
           submission_token = NULL,
           submission_lease_until = NULL,
           updated_at = NOW()
     WHERE o.id = v_order.id;

    RETURN QUERY SELECT FALSE, v_order.id, 'expired'::TEXT, NULL::UUID, 'quote_expired'::TEXT;
    RETURN;
  END IF;

  IF v_order.submission_state <> 'quoted' THEN
    RETURN QUERY SELECT FALSE, v_order.id, v_order.submission_state, NULL::UUID, 'invalid_state'::TEXT;
    RETURN;
  END IF;

  v_token := gen_random_uuid();

  UPDATE public.creative_tv_agent_orders AS o
     SET submission_state = 'submitting',
         submission_token = v_token,
         submission_lease_until = to_timestamp(v_order.expires + 825),
         updated_at = NOW()
   WHERE o.id = v_order.id;

  RETURN QUERY SELECT TRUE, v_order.id, 'submitting'::TEXT, v_token, 'claimed'::TEXT;
END;
$$;

-- Releases a claimed submission ONLY when the caller holds the exact matching
-- submission_token and no on-chain receipt has been recorded yet.
CREATE OR REPLACE FUNCTION public.release_creative_tv_agent_order_submission(
  p_wallet_address TEXT,
  p_order_id UUID,
  p_submission_token UUID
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

  IF p_order_id IS NULL OR p_submission_token IS NULL THEN
    RETURN FALSE;
  END IF;

  PERFORM 1
    FROM public.creative_tv_agent_usage AS u
   WHERE u.wallet_address = v_wallet
   FOR UPDATE;

  UPDATE public.creative_tv_agent_orders AS o
     SET submission_state = 'quoted',
         submission_token = NULL,
         submission_lease_until = NULL,
         updated_at = NOW()
   WHERE o.id = p_order_id
     AND o.wallet_address = v_wallet
     AND o.submission_state = 'submitting'
     AND o.submission_token = p_submission_token
     AND o.tx_log_key IS NULL;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_expired_creative_tv_agent_turns(TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_creative_tv_agent_entitlement(TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reserve_creative_tv_agent_turn(TEXT, TEXT, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_creative_tv_agent_turn(TEXT, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.renew_creative_tv_agent_turn_lease(TEXT, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_creative_tv_agent_order_submission(TEXT, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_creative_tv_agent_order_submission(TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.reconcile_expired_creative_tv_agent_turns(TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.get_creative_tv_agent_entitlement(TEXT, INTEGER)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_creative_tv_agent_turn(TEXT, TEXT, INTEGER, INTEGER)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_creative_tv_agent_turn(TEXT, UUID, BOOLEAN)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.renew_creative_tv_agent_turn_lease(TEXT, UUID, INTEGER)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_creative_tv_agent_order_submission(TEXT, UUID, BIGINT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.release_creative_tv_agent_order_submission(TEXT, UUID, UUID)
  TO service_role;
