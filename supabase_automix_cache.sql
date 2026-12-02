-- Optional shared zero-data AutoMix JSON track-map cache (~2 KB per song)
-- Run once in Supabase SQL Editor to let Desktop & Android share BPM, beat grids,
-- intro drop points, outro exit points, and vocal regions with 0 extra audio bandwidth.

CREATE TABLE IF NOT EXISTS public.automix_track_maps (
  fingerprint TEXT PRIMARY KEY,
  analysis_version INTEGER NOT NULL DEFAULT 4,
  analysis_json JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.automix_track_maps ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'automix_track_maps' AND policyname = 'Allow public read automix_track_maps'
  ) THEN
    CREATE POLICY "Allow public read automix_track_maps"
      ON public.automix_track_maps FOR SELECT USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'automix_track_maps' AND policyname = 'Allow public upsert automix_track_maps'
  ) THEN
    CREATE POLICY "Allow public upsert automix_track_maps"
      ON public.automix_track_maps FOR INSERT WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'automix_track_maps' AND policyname = 'Allow public update automix_track_maps'
  ) THEN
    CREATE POLICY "Allow public update automix_track_maps"
      ON public.automix_track_maps FOR UPDATE USING (true) WITH CHECK (true);
  END IF;
END $$;
