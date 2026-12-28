-- =============================================================================
-- Migration 0006: Supabase Realtime Publication Readiness (Phase 1 Foundation)
-- Registers realtime-eligible tables only when supabase_realtime exists.
-- Note: Matching and negotiation workflows are deferred to Stage 2+.
-- =============================================================================

DO $$
DECLARE
  tbl TEXT;
  realtime_tables TEXT[] := ARRAY[
    'ride_requests',
    'offers',
    'request_notifications',
    'events'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH tbl IN ARRAY realtime_tables LOOP
      IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = tbl
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
      END IF;
    END LOOP;
  END IF;
END $$;
