-- Couchpilot web dashboard (client/) in remote mode: ONE owner account can read the pipeline and make
-- approve / skip / restore decisions. Nobody else can: the anon key and every other signed-in account see zero rows.
--
-- Access model
--   * couchpilot.owner holds exactly one email: USER_EMAIL from .env, written by `uv run couchpilot db set-owner`
--     (through couchpilot.set_owner, the only couchpilot function jobhunter_app may call). No email is stored in git.
--   * The owner is the Supabase Auth user whose confirmed email equals that email (couchpilot.is_owner()).
--   * Reads: SELECT on the four job tables, filtered by RLS to the owner.
--   * Writes: none directly. The only write path is public.couchpilot_decide(), which allows exactly the transitions
--     `couchpilot approve` / `couchpilot reject` allow, with the same per-company and already-sent checks
--     (couchpilot/decisions.py holds the same rules for DB_MODE=local). It can never mark anything applied:
--     submitting stays with /job-apply (CLAUDE.md guardrails 2 and 8).
--   * Realtime: public.events (the pipeline's change log) is published so the dashboard updates live.
-- Rollback: supabase/sql/couchpilot_rollback.sql.

CREATE SCHEMA IF NOT EXISTS couchpilot;            -- not in the Data API's exposed schemas
REVOKE ALL ON SCHEMA couchpilot FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA couchpilot TO authenticated; -- RLS policies run couchpilot.is_owner() as the caller
GRANT USAGE ON SCHEMA couchpilot TO jobhunter_app; -- `couchpilot db set-owner` / `db status`

CREATE TABLE IF NOT EXISTS couchpilot.owner (
    singleton  BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),   -- at most one row
    email      TEXT NOT NULL CHECK (email = lower(email) AND position('@' IN email) > 1),
    set_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE couchpilot.owner ENABLE ROW LEVEL SECURITY;  -- no policies: only the functions below touch it
REVOKE ALL ON couchpilot.owner FROM PUBLIC, anon, authenticated, jobhunter_app;

-- ISO-8601 UTC text in the exact shape couchpilot.db.now() writes ("2026-12-08T13:05:09+00:00").
CREATE OR REPLACE FUNCTION couchpilot.iso_ts(t TIMESTAMPTZ)
RETURNS TEXT LANGUAGE sql STABLE SET search_path = ''
AS $$ SELECT to_char(t AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') || '+00:00' $$;
REVOKE ALL ON FUNCTION couchpilot.iso_ts(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION couchpilot.owner_email()
RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT o.email FROM couchpilot.owner o $$;
REVOKE ALL ON FUNCTION couchpilot.owner_email() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION couchpilot.owner_email() TO jobhunter_app;

-- Sets (or replaces) the one owner; returns the previous owner, if any. Called by `couchpilot db set-owner`.
-- jobhunter_app can already read and write every job row, so letting it choose who views them adds no data access.
CREATE OR REPLACE FUNCTION couchpilot.set_owner(p_email TEXT)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_email TEXT := lower(btrim(p_email));
  v_prev  TEXT;
BEGIN
  IF v_email IS NULL OR v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
    RAISE EXCEPTION 'Not an email address: %', p_email USING ERRCODE = '22023';
  END IF;
  SELECT o.email INTO v_prev FROM couchpilot.owner o;
  INSERT INTO couchpilot.owner (singleton, email) VALUES (TRUE, v_email)
  ON CONFLICT (singleton) DO UPDATE SET email = excluded.email, set_at = now();
  RETURN v_prev;
END
$$;
REVOKE ALL ON FUNCTION couchpilot.set_owner(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION couchpilot.set_owner(TEXT) TO jobhunter_app;

CREATE OR REPLACE FUNCTION couchpilot.is_owner()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM auth.users u
    JOIN couchpilot.owner o ON o.email = lower(u.email)
    WHERE u.id = (SELECT auth.uid())
      AND u.email_confirmed_at IS NOT NULL
  )
$$;
REVOKE ALL ON FUNCTION couchpilot.is_owner() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION couchpilot.is_owner() TO authenticated;

-- ---- reads ---------------------------------------------------------------------------------------------------------
GRANT SELECT ON public.jobs, public.scores, public.applications, public.events TO authenticated;

DROP POLICY IF EXISTS couchpilot_owner_read ON public.jobs;
DROP POLICY IF EXISTS couchpilot_owner_read ON public.scores;
DROP POLICY IF EXISTS couchpilot_owner_read ON public.applications;
DROP POLICY IF EXISTS couchpilot_owner_read ON public.events;
CREATE POLICY couchpilot_owner_read ON public.jobs FOR SELECT TO authenticated USING ((SELECT couchpilot.is_owner()));
CREATE POLICY couchpilot_owner_read ON public.scores FOR SELECT TO authenticated USING ((SELECT couchpilot.is_owner()));
CREATE POLICY couchpilot_owner_read ON public.applications FOR SELECT TO authenticated USING ((SELECT couchpilot.is_owner()));
CREATE POLICY couchpilot_owner_read ON public.events FOR SELECT TO authenticated USING ((SELECT couchpilot.is_owner()));

-- ---- who am I ------------------------------------------------------------------------------------------------------
-- owner_set lets the page tell "nobody is the owner yet" (run `couchpilot db set-owner`) from "you are not the owner".
-- The owner's address itself is never returned to other accounts.
CREATE OR REPLACE FUNCTION public.couchpilot_whoami()
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'user_id', auth.uid(),
    'email', (SELECT u.email FROM auth.users u WHERE u.id = (SELECT auth.uid())),
    'owner', couchpilot.is_owner(),
    'owner_set', EXISTS (SELECT 1 FROM couchpilot.owner)
  )
$$;
REVOKE ALL ON FUNCTION public.couchpilot_whoami() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.couchpilot_whoami() TO authenticated;

-- ---- decisions -----------------------------------------------------------------------------------------------------
-- approve : scored | rejected | failed | needs_input | needs_manual  -> approved   (same set as `couchpilot approve`)
-- reject  : any open or attention state                             -> rejected   (never an applied/closed job)
-- restore : approved | rejected (scored, nothing sent)              -> scored     (back into the digest; undo)
-- Excluded companies are never scored (scoring.validate_score), and `couchpilot queue --state approved` re-checks
-- exclusions, the company cap and fuzzy already-sent matches before /job-apply sees anything, so the YAML-only rules
-- stay enforced at submit time.
CREATE OR REPLACE FUNCTION public.couchpilot_decide(p_job_id BIGINT, p_decision TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  j        public.jobs%ROWTYPE;
  v_now    TEXT := couchpilot.iso_ts(now());
  v_since  TEXT := couchpilot.iso_ts(now() - INTERVAL '30 days');
  v_cap    CONSTANT INT := 2;  -- limits.max_apps_per_company_30d in config/profile.yaml
  v_taken  INT;
  v_prev   RECORD;
  v_state  TEXT;
  v_reason TEXT;
BEGIN
  IF NOT couchpilot.is_owner() THEN
    RAISE EXCEPTION 'Only the Couchpilot owner (USER_EMAIL) can do this' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO j FROM public.jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown job #%', p_job_id USING ERRCODE = 'P0002';
  END IF;

  IF p_decision = 'approve' THEN
    IF j.state NOT IN ('scored', 'rejected', 'failed', 'needs_input', 'needs_manual') THEN
      RAISE EXCEPTION '#% is %; cannot approve', p_job_id, j.state;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.scores s WHERE s.job_id = p_job_id) THEN
      RAISE EXCEPTION '#% is not scored yet', p_job_id;
    END IF;
    SELECT count(*) INTO v_taken FROM (
      SELECT 1 FROM public.applications a
       WHERE a.company_norm = j.company_norm AND a.status = 'applied' AND a.created_at >= v_since
      UNION ALL
      SELECT 1 FROM public.jobs x WHERE x.company_norm = j.company_norm AND x.state = 'approved'
    ) t;
    IF v_taken >= v_cap THEN
      RAISE EXCEPTION '% already has % approved/applied in 30 days', j.company, v_cap;
    END IF;
    SELECT a.job_id, a.created_at INTO v_prev
      FROM public.applications a JOIN public.jobs x ON x.id = a.job_id
     WHERE a.status = 'applied'
       AND (a.job_id = p_job_id OR (x.company_norm = j.company_norm AND x.title_norm = j.title_norm))
     ORDER BY a.created_at DESC LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'CV already sent for this role (#%, %)', v_prev.job_id, left(v_prev.created_at, 10);
    END IF;
    v_state := 'approved';
    v_reason := 'approved in Couchpilot';

  ELSIF p_decision = 'reject' THEN
    IF j.state NOT IN ('candidate', 'described', 'scored', 'approved', 'needs_input', 'needs_manual',
                       'easy_apply_manual', 'failed') THEN
      RAISE EXCEPTION '#% is %; cannot skip', p_job_id, j.state;
    END IF;
    v_state := 'rejected';
    v_reason := 'rejected in Couchpilot';

  ELSIF p_decision = 'restore' THEN
    IF j.state NOT IN ('approved', 'rejected') THEN
      RAISE EXCEPTION '#% is %; only approved or skipped jobs can be restored', p_job_id, j.state;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.scores s WHERE s.job_id = p_job_id) THEN
      RAISE EXCEPTION '#% has no score to return to', p_job_id;
    END IF;
    IF EXISTS (SELECT 1 FROM public.applications a WHERE a.job_id = p_job_id AND a.status = 'applied') THEN
      RAISE EXCEPTION '#% was already sent; it cannot go back to the digest', p_job_id;
    END IF;
    v_state := 'scored';
    v_reason := 'restored in Couchpilot';

  ELSE
    RAISE EXCEPTION 'Unknown decision %', p_decision USING ERRCODE = '22023';
  END IF;

  UPDATE public.jobs SET state = v_state, state_reason = v_reason, updated_at = v_now WHERE id = p_job_id;
  INSERT INTO public.events(ts, job_id, event, detail) VALUES (v_now, p_job_id, 'state:' || v_state, v_reason);

  RETURN jsonb_build_object('id', p_job_id, 'state', v_state, 'state_reason', v_reason,
                            'updated_at', v_now, 'previous_state', j.state);
END
$$;
REVOKE ALL ON FUNCTION public.couchpilot_decide(BIGINT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.couchpilot_decide(BIGINT, TEXT) TO authenticated;

-- ---- realtime ------------------------------------------------------------------------------------------------------
-- Only the change log is published. jobs is not: `discover` touches last_seen on thousands of rows per run.
-- Realtime applies the RLS policy above per subscriber, so only the owner receives events.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (SELECT 1 FROM pg_publication_tables
                     WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'events') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.events;
  END IF;
END $$;
