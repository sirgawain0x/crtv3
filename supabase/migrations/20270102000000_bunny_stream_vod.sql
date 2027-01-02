-- Allow Bunny Stream as a VOD provider while keeping Livepeer and FrameWorks valid.
ALTER TABLE public.video_assets
  DROP CONSTRAINT IF EXISTS video_assets_provider_check;

ALTER TABLE public.video_assets
  ADD CONSTRAINT video_assets_provider_check
  CHECK (provider = ANY (ARRAY['livepeer'::text, 'frameworks'::text, 'bunny'::text]));

ALTER TABLE public.video_assets
  ADD COLUMN IF NOT EXISTS bunny_video_id text;

CREATE UNIQUE INDEX IF NOT EXISTS video_assets_bunny_video_id_unique
  ON public.video_assets (bunny_video_id)
  WHERE bunny_video_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.bunny_webhook_receipts (
  event_key text PRIMARY KEY,
  video_guid text NOT NULL,
  status integer NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.bunny_webhook_receipts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.bunny_webhook_receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.bunny_webhook_receipts TO service_role;

CREATE TABLE IF NOT EXISTS public.bunny_upload_sessions (
  bunny_video_id text PRIMARY KEY,
  creator_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.bunny_upload_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.bunny_upload_sessions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.bunny_upload_sessions TO service_role;
