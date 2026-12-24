-- The remote dashboard's approve now enforces the same rules as `couchpilot approve` (couchpilot/decisions.py):
-- the per-company cap and the excluded companies from config/*.yaml, and fuzzy already-sent titles.
--
--   * couchpilot.policy holds the cap and the exclusions; `uv run couchpilot db setup` pushes them from the YAML
--     through couchpilot.set_policy (couchpilot/policy.py). The YAML stays the source of truth.
--   * Approvals for one company are serialized with a transaction advisory lock keyed on
--     'couchpilot.company:' || company_norm, the same key couchpilot.db.lock_company takes, so two approvals cannot
--     both pass the cap check.
--   * The fuzzy matchers mirror rapidfuzz: indel_ratio = fuzz.ratio, indel_ratio(token_sort(a), token_sort(b)) =
--     fuzz.token_sort_ratio (rapidfuzz 3 has no default processor).
-- Rollback: supabase/sql/couchpilot_rollback.sql.

CREATE TABLE IF NOT EXISTS couchpilot.policy (
    singleton                 BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),   -- at most one row
    max_apps_per_company_30d  INT NOT NULL CHECK (max_apps_per_company_30d BETWEEN 0 AND 2),  -- CLAUDE.md guardrail 7
    excluded                  JSONB NOT NULL CHECK (jsonb_typeof(excluded) = 'array'),
    synced_at                 TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE couchpilot.policy ENABLE ROW LEVEL SECURITY;  -- no policies: only the functions below touch it
REVOKE ALL ON couchpilot.policy FROM PUBLIC, anon, authenticated, jobhunter_app;

-- p_excluded: [{"name": "...", "compact": ["alias without spaces", ...], "local": ["normalized local name", ...]}]
-- (filters.Filters.excluded). jobhunter_app may set it: it already writes every job row, and the cap is bounded.
CREATE OR REPLACE FUNCTION couchpilot.set_policy(p_cap INT, p_excluded JSONB)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_cap IS NULL OR p_cap NOT BETWEEN 0 AND 2 THEN
    RAISE EXCEPTION 'max_apps_per_company_30d must be 0..2, got %', p_cap USING ERRCODE = '22023';
  END IF;
  IF p_excluded IS NULL OR jsonb_typeof(p_excluded) <> 'array' OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_excluded) e
        WHERE jsonb_typeof(e -> 'name') IS DISTINCT FROM 'string'
           OR jsonb_typeof(e -> 'compact') IS DISTINCT FROM 'array'
           OR jsonb_typeof(e -> 'local') IS DISTINCT FROM 'array'
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(e -> 'compact') c WHERE jsonb_typeof(c) <> 'string')
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(e -> 'local') l WHERE jsonb_typeof(l) <> 'string')) THEN
    RAISE EXCEPTION 'excluded must be an array of {name, compact[], local[]}' USING ERRCODE = '22023';
  END IF;
  INSERT INTO couchpilot.policy (singleton, max_apps_per_company_30d, excluded) VALUES (TRUE, p_cap, p_excluded)
  ON CONFLICT (singleton) DO UPDATE
    SET max_apps_per_company_30d = excluded.max_apps_per_company_30d, excluded = excluded.excluded, synced_at = now();
END
$$;
REVOKE ALL ON FUNCTION couchpilot.set_policy(INT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION couchpilot.set_policy(INT, JSONB) TO jobhunter_app;

-- rapidfuzz fuzz.ratio: 200 * LCS / (len a + len b), 100 when both are empty. Lengths in code points, like Python.
CREATE OR REPLACE FUNCTION couchpilot.indel_ratio(a TEXT, b TEXT)
RETURNS NUMERIC LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = ''
AS $$
DECLARE
  x    TEXT[] := COALESCE(string_to_array(a, NULL), '{}');
  y    TEXT[] := COALESCE(string_to_array(b, NULL), '{}');
  n    INT := cardinality(x);
  m    INT := cardinality(y);
  prev INT[];
  cur  INT[];
BEGIN
  IF n + m = 0 THEN
    RETURN 100;
  END IF;
  -- prev[k + 1] = LCS of x[1..i-1] and y[1..k]; index 1 is the empty prefix of y.
  prev := array_fill(0, ARRAY[m + 1]);
  FOR i IN 1..n LOOP
    cur := array_fill(0, ARRAY[m + 1]);
    FOR k IN 1..m LOOP
      IF x[i] COLLATE "C" = y[k] COLLATE "C" THEN
        cur[k + 1] := prev[k] + 1;
      ELSE
        cur[k + 1] := greatest(prev[k + 1], cur[k]);
      END IF;
    END LOOP;
    prev := cur;
  END LOOP;
  RETURN 200.0 * prev[m + 1] / (n + m);
END
$$;
REVOKE ALL ON FUNCTION couchpilot.indel_ratio(TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- The token_sort_ratio preprocessing: whitespace-split tokens in code-point order (Python's sorted()), joined by ' '.
CREATE OR REPLACE FUNCTION couchpilot.token_sort(t TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT COALESCE(string_agg(w, ' ' ORDER BY w COLLATE "C"), '')
    FROM regexp_split_to_table(COALESCE(t, ''), '[[:space:]]+') AS s(w)
   WHERE w <> ''
$$;
REVOKE ALL ON FUNCTION couchpilot.token_sort(TEXT) FROM PUBLIC, anon, authenticated;

-- filters.Filters.excluded_company on an already normalized name (jobs.company_norm = filters.normalize_company):
-- the excluded company's name, or NULL.
CREATE OR REPLACE FUNCTION couchpilot.excluded_company(p_company_norm TEXT)
RETURNS TEXT LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH n AS (SELECT p_company_norm AS norm, replace(p_company_norm, ' ', '') AS compact)
  SELECT e.value ->> 'name'
    FROM n, couchpilot.policy p, jsonb_array_elements(p.excluded) WITH ORDINALITY AS e(value, ord)
   WHERE n.compact <> ''
     AND (EXISTS (SELECT 1 FROM jsonb_array_elements_text(e.value -> 'local') l(alias) WHERE l.alias = n.norm)
          OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(e.value -> 'compact') c(alias)
                      WHERE n.compact = c.alias
                         OR (char_length(c.alias) >= 5 AND starts_with(n.compact, c.alias))
                         OR couchpilot.indel_ratio(n.compact, c.alias) >= 90))
   ORDER BY e.ord
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION couchpilot.excluded_company(TEXT) FROM PUBLIC, anon, authenticated;

-- What the dashboard shows and checks before asking: the cap (2, the guardrail, until synced) and whether it is synced.
CREATE OR REPLACE FUNCTION public.couchpilot_policy()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_cap INT;
BEGIN
  IF NOT couchpilot.is_owner() THEN
    RAISE EXCEPTION 'Only the Couchpilot owner (USER_EMAIL) can do this' USING ERRCODE = '42501';
  END IF;
  SELECT p.max_apps_per_company_30d INTO v_cap FROM couchpilot.policy p;
  RETURN jsonb_build_object('max_apps_per_company_30d', COALESCE(v_cap, 2), 'synced', v_cap IS NOT NULL);
END
$$;
REVOKE ALL ON FUNCTION public.couchpilot_policy() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.couchpilot_policy() TO authenticated;

-- ---- decisions -----------------------------------------------------------------------------------------------------
-- approve : scored | rejected | failed | needs_input | needs_manual  -> approved   (same set as `couchpilot approve`)
-- reject  : any open or attention state                             -> rejected   (never an applied/closed job)
-- restore : approved | rejected (scored, nothing sent)              -> scored     (back into the digest; undo)
CREATE OR REPLACE FUNCTION public.couchpilot_decide(p_job_id BIGINT, p_decision TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  j          public.jobs%ROWTYPE;
  v_now      TEXT := couchpilot.iso_ts(now());
  v_since    TEXT := couchpilot.iso_ts(now() - INTERVAL '30 days');
  v_cap      INT;
  v_excluded TEXT;
  v_taken    INT;
  v_prev     RECORD;
  v_state    TEXT;
  v_reason   TEXT;
BEGIN
  IF NOT couchpilot.is_owner() THEN
    RAISE EXCEPTION 'Only the Couchpilot owner (USER_EMAIL) can do this' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO j FROM public.jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown job #%', p_job_id USING ERRCODE = 'P0002';
  END IF;

  IF p_decision = 'approve' THEN
    SELECT p.max_apps_per_company_30d INTO v_cap FROM couchpilot.policy p;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Limits and exclusions are not synced yet: run `uv run couchpilot db setup`';
    END IF;
    IF j.state NOT IN ('scored', 'rejected', 'failed', 'needs_input', 'needs_manual') THEN
      RAISE EXCEPTION '#%: state is %; cannot approve', p_job_id, j.state;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.scores s WHERE s.job_id = p_job_id) THEN
      RAISE EXCEPTION '#%: not scored yet', p_job_id;
    END IF;
    v_excluded := couchpilot.excluded_company(j.company_norm);
    IF v_excluded IS NOT NULL THEN
      RAISE EXCEPTION '#%: excluded company: % (matched ''%'')', p_job_id, v_excluded, j.company;
    END IF;
    -- One approval per company at a time, so the count below cannot go stale before the UPDATE commits.
    PERFORM pg_advisory_xact_lock(hashtextextended('couchpilot.company:' || j.company_norm, 0));
    SELECT count(*) INTO v_taken FROM (
      SELECT 1 FROM public.applications a
       WHERE a.company_norm = j.company_norm AND a.status = 'applied' AND a.created_at >= v_since
      UNION ALL
      SELECT 1 FROM public.jobs x WHERE x.company_norm = j.company_norm AND x.state = 'approved'
    ) t;
    IF v_taken >= v_cap THEN
      RAISE EXCEPTION '#%: % already has % approved/applied in 30 days', p_job_id, j.company, v_cap;
    END IF;
    -- db.already_sent: this job, or the same company with token_sort_ratio >= db.SIMILAR_TITLE_MIN (95).
    SELECT a.job_id, a.created_at INTO v_prev
      FROM public.applications a JOIN public.jobs x ON x.id = a.job_id
     WHERE a.status = 'applied'
       AND (a.job_id = p_job_id
            OR (x.company_norm = j.company_norm
                AND couchpilot.indel_ratio(couchpilot.token_sort(x.title_norm), couchpilot.token_sort(j.title_norm)) >= 95))
     ORDER BY a.created_at DESC LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION '#%: CV already sent for this role (#%, %)', p_job_id, v_prev.job_id, left(v_prev.created_at, 10);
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
