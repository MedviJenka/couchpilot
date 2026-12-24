-- Undo 20261208000000_couchpilot_dashboard.sql: the job tables go back to "jobhunter_app only".
-- Run in the SQL editor, then remove the migration file (or add a new migration with this content).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication_tables
             WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'events') THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.events;
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.couchpilot_decide(BIGINT, TEXT);
DROP FUNCTION IF EXISTS public.couchpilot_policy();
DROP FUNCTION IF EXISTS public.couchpilot_whoami();

DROP POLICY IF EXISTS couchpilot_owner_read ON public.jobs;
DROP POLICY IF EXISTS couchpilot_owner_read ON public.scores;
DROP POLICY IF EXISTS couchpilot_owner_read ON public.applications;
DROP POLICY IF EXISTS couchpilot_owner_read ON public.events;
REVOKE ALL ON public.jobs, public.scores, public.applications, public.events FROM authenticated;

-- Cascades to everything else in the schema: owner, policy, is_owner(), owner_email(), set_owner(), set_policy(),
-- iso_ts(), indel_ratio(), token_sort(), excluded_company().
DROP SCHEMA IF EXISTS couchpilot CASCADE;
