-- Enforce one catalog row per Livepeer playback id (forward-fix for ambiguous playback bindings).
-- Prod snapshot (read-only, 2025-12-08 ET): 54 rows, 54 non-null playback_id, 54 distinct, 0 duplicates.

DROP INDEX IF EXISTS public.idx_video_assets_playback_id;

CREATE UNIQUE INDEX IF NOT EXISTS video_assets_playback_id_key
  ON public.video_assets (playback_id)
  WHERE playback_id IS NOT NULL AND length(btrim(playback_id)) > 0;