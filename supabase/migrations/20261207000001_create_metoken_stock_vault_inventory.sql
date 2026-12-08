-- Durable per-vault Stock Vault holdings inventory for Base B20 exits.
-- Persists discovered stock addresses and the monotonic last scanned block cursor
-- atomically across serverless cold starts and concurrent invocations.

CREATE TABLE IF NOT EXISTS public.metoken_stock_vault_inventory (
  me_token_address TEXT PRIMARY KEY,
  stocks TEXT[] NOT NULL DEFAULT '{}',
  last_scanned_block BIGINT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.metoken_stock_vault_inventory ENABLE ROW LEVEL SECURITY;

-- Explicit grants required by Supabase Data API hardening:
-- deny direct anon/authenticated access and grant service_role explicitly.
REVOKE ALL ON TABLE public.metoken_stock_vault_inventory FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.metoken_stock_vault_inventory TO service_role;

-- Atomic server-side merge: unions discovered stock addresses and advances
-- last_scanned_block monotonically via GREATEST so concurrent serverless writes
-- never overwrite newer inventory or move the cursor backward.
CREATE OR REPLACE FUNCTION public.merge_metoken_stock_vault_inventory(
  p_me_token_address TEXT,
  p_stocks TEXT[],
  p_last_scanned_block BIGINT
)
RETURNS TABLE (
  stocks TEXT[],
  last_scanned_block BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  INSERT INTO public.metoken_stock_vault_inventory (
    me_token_address,
    stocks,
    last_scanned_block,
    updated_at
  )
  VALUES (
    LOWER(p_me_token_address),
    COALESCE(
      ARRAY(
        SELECT DISTINCT LOWER(s)
        FROM unnest(COALESCE(p_stocks, '{}')) AS s
        WHERE s IS NOT NULL AND s <> ''
      ),
      '{}'
    ),
    p_last_scanned_block,
    NOW()
  )
  ON CONFLICT (me_token_address) DO UPDATE SET
    stocks = ARRAY(
      SELECT DISTINCT s
      FROM unnest(
        COALESCE(public.metoken_stock_vault_inventory.stocks, '{}') ||
        COALESCE(EXCLUDED.stocks, '{}')
      ) AS s
      WHERE s IS NOT NULL AND s <> ''
    ),
    last_scanned_block = GREATEST(
      public.metoken_stock_vault_inventory.last_scanned_block,
      EXCLUDED.last_scanned_block
    ),
    updated_at = NOW()
  RETURNING
    public.metoken_stock_vault_inventory.stocks,
    public.metoken_stock_vault_inventory.last_scanned_block;
END;
$$;

REVOKE ALL ON FUNCTION public.merge_metoken_stock_vault_inventory(TEXT, TEXT[], BIGINT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_metoken_stock_vault_inventory(TEXT, TEXT[], BIGINT)
  TO service_role;
