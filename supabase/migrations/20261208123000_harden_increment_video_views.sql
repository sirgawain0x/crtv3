CREATE OR REPLACE FUNCTION public.increment_video_views(p_playback_id TEXT)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  new_count INT;
BEGIN
  UPDATE public.video_assets
  SET views_count = COALESCE(views_count, 0) + 1
  WHERE playback_id = p_playback_id
  RETURNING views_count INTO new_count;
  RETURN new_count;
END;
$$;

REVOKE ALL ON FUNCTION public.increment_video_views(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_video_views(TEXT) TO service_role;

COMMENT ON FUNCTION public.increment_video_views(TEXT) IS
  'Atomically increment views_count of a video asset. Restricted to service_role; search_path locked to public, pg_temp.';
