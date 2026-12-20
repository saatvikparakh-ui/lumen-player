-- Lumen Permanent Listening Stats Schema for Supabase
-- Run this once in the Supabase SQL Editor for project: dyhoiurkonczinwvfhdp

CREATE TABLE IF NOT EXISTS public.listening_events (
  event_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  track_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT 'Unknown Track',
  artist TEXT NOT NULL DEFAULT 'Unknown Artist',
  album TEXT,
  genre TEXT,
  artwork_url TEXT,
  event_type TEXT NOT NULL DEFAULT 'play',
  listened_seconds INTEGER NOT NULL DEFAULT 0 CHECK (listened_seconds >= 0),
  track_duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK (track_duration_seconds >= 0),
  played_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source TEXT DEFAULT 'player',
  client_platform TEXT DEFAULT 'web',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_listening_events_user_time
  ON public.listening_events (user_id, played_at DESC);

CREATE INDEX IF NOT EXISTS idx_listening_events_user_track
  ON public.listening_events (user_id, track_id);

CREATE TABLE IF NOT EXISTS public.user_listening_rollups (
  user_id TEXT NOT NULL,
  period_key TEXT NOT NULL,
  stats_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, period_key)
);

-- Enable Row Level Security with permissive anon policies matching Lumen's existing client pattern
-- (Tighten with auth.uid() once full Supabase Auth JWT sessions are enforced everywhere.)
ALTER TABLE public.listening_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_listening_rollups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "lumen_listening_events_rw" ON public.listening_events;
CREATE POLICY "lumen_listening_events_rw"
  ON public.listening_events
  FOR ALL
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "lumen_listening_rollups_rw" ON public.user_listening_rollups;
CREATE POLICY "lumen_listening_rollups_rw"
  ON public.user_listening_rollups
  FOR ALL
  USING (true)
  WITH CHECK (true);
