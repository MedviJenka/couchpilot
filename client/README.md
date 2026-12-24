# Couchpilot web

A live cockpit for the Couchpilot job pipeline: React + Vite + TypeScript, Tailwind v4, Motion, Recharts and d3-force.
It shows whichever store the CLI uses, chosen by `DB_MODE` in the repo's `.env`:

- **Remote** (`DB_MODE=remote`, default): the browser reads the Supabase project directly, signed in as `USER_EMAIL`,
  and stays in sync over Supabase Realtime.
- **Local** (`DB_MODE=local`): `uv run couchpilot serve` serves this page plus a small JSON API over the SQLite file
  on 127.0.0.1; the page polls it for new pipeline events every few seconds.

`USER_EMAIL` is the cockpit's one owner. A Claude copilot runs on the viewer's own API key (bring your own key).

| View | What it does |
|---|---|
| **Cockpit** | KPIs, funnel, per-day pulse (small multiples), fit histogram with your thresholds, role families, 18-week activity heatmap, live event feed, top companies with the 2-per-30-days cap, apply outcomes |
| **Triage** | Swipe deck for scored matches: drag right or press → to approve, left or ← to skip, ↑ for details, Z to undo. A list mode as well |
| **Jobs** | Every posting: search, state and family filters, sorting, paging. Filters live in the URL |
| **Applications** | Sent CVs by day, the "needs you" board (missing answers, manual applies, Easy Apply, failures), company caps, the approved queue |
| **Constellation** | A force-directed graph: companies orbit the role-family hubs they hire for. Size = matches, brightness = best fit, green ring = CV sent |
| **Config** | Edit `config/{profile,roles,exclusions,answers}.yaml` as forms or raw YAML through `couchpilot serve` (either mode; not the static Docker image). Saves are validated (regexes, ranges, CVs, no email addresses, run caps no higher than the guardrails), keep the files' comments, refuse a file changed on disk since it was opened, and keep the previous copy as `.yaml.bak` |
| **Copilot** | Streaming chat with Claude over read-only tools (`search_jobs`, `get_job`, `pipeline_stats`, `company_overview`, `recent_activity`) |
| **Job drawer** | Any job via `?job=<id>`: score, gaps, cover note, posting text, timeline, approve / skip / restore, and Claude analyses (interview prep, second opinion, questions to ask) |

When nothing is configured the app runs on a fictional **demo** dataset, so it can be explored right away.

## Configuration

There is no separate client config: the page reads `/couchpilot.json` at start, built from the **repo's `.env`**
(the same file the CLI reads). Only public values are picked, by name:

| `.env` | Used for |
|---|---|
| `DB_MODE` | `remote` (Supabase) or `local` (`couchpilot serve`) |
| `USER_EMAIL` | the owner: pre-filled, read-only sign-in email; shown in the sidebar |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | remote mode only. A secret / service_role key is refused |
| `COUCHPILOT_PORT` | port of `couchpilot serve` and Docker (default 8888) |

You don't have to edit `.env` by hand for the two Supabase values: the sign-in screen and Settings have a **Connect
Supabase** form (project URL + publishable key). It posts to `/couchpilot/env` on `couchpilot serve` or the Vite dev
server, which validate the values, refuse secret / service_role keys, and update only `SUPABASE_URL` and
`SUPABASE_PUBLISHABLE_KEY` in `.env` (other lines are kept). The Docker image is static and can't write `.env`.

The secret key and the database password never reach the page. Who serves `/couchpilot.json`: `couchpilot serve`
(live from `.env`), the Vite dev server (live from `../.env`), or a file written into `dist/` at build time (Docker).

## Run it

```bash
cd client && npm ci && npm run build     # once, and after pulling client changes
cd .. && uv run couchpilot serve          # http://localhost:8888, either mode
```

Docker, remote mode only (no database container: Supabase is remote; with `DB_MODE=local` the build stops and
points you to `couchpilot serve`):

```bash
docker compose up --build -d             # http://localhost:8888, loopback only  (COUCHPILOT_PORT to change)
```

The image is a static build served by unprivileged nginx (read-only root filesystem, all capabilities dropped,
security headers and a strict CSP, `/healthz` for the health check). The port is published on 127.0.0.1 only:
`/couchpilot.json` carries `USER_EMAIL` and must not be on the LAN. The CSP's `connect-src` names only this site,
`api.anthropic.com` and the exact origin of `SUPABASE_URL` (rendered into the nginx config at build time, never
`*.supabase.co`; rebuild after changing it). `couchpilot serve` sends the same headers.

Development: `npm run dev` (http://localhost:5173). In local mode run `uv run couchpilot serve` next to it; Vite
proxies `/api` to it.

## One-time Supabase setup (remote mode)

The job tables are closed to the publishable key. The dashboard migration opens them, read-only, to **one owner**:

1. `uv run couchpilot db setup` (through the Supabase CLI login: `supabase login` and `supabase link` once; no password) applies the migrations, including
   `supabase/migrations/20261208000000_couchpilot_dashboard.sql`, and does step 2 too. The dashboard migration adds:
   - `couchpilot.owner`, a single row holding the owner's email (not exposed over the API, never in git);
   - `SELECT` on `jobs`, `scores`, `applications`, `events` for the signed-in owner only (RLS);
   - `public.couchpilot_decide(job_id, 'approve'|'reject'|'restore')`, the only write path. It follows the
     `couchpilot approve` rules (scored first, at most 2 per company in 30 days, never a role whose CV was sent)
     and can never mark anything applied;
   - Realtime on `public.events`, the pipeline's change log.
2. `uv run couchpilot db set-owner` makes `USER_EMAIL` from `.env` the owner (run it again after changing
   `USER_EMAIL`; the previous address loses access). `uv run couchpilot db status` shows the current owner.
3. Auth → URL Configuration: add `http://localhost:5173` and/or `http://localhost:8888` (and any deployed URL) to
   the redirect URLs, so magic links and Google sign-in come back to the app.
4. *(Optional) Sign in with Google.* In the [Google Auth Platform console](https://console.cloud.google.com/auth/clients/create)
   create an OAuth client of type **Web application**:
   - Authorized JavaScript origins: the same app URLs as step 3 (`http://localhost:5173`, `http://localhost:8888`, ...);
   - Authorized redirect URI: the callback shown on Supabase → Authentication → Providers → Google
     (`https://<project-ref>.supabase.co/auth/v1/callback`);
   - Data Access (Scopes): `openid`, `userinfo.email`, `userinfo.profile`. Nothing more.

   Paste the Client ID and Client Secret into that Google provider page and enable it. The secret lives only in
   Supabase, never in this app or its `.env`. The Google account must be `USER_EMAIL` (the button pre-selects it).

Sign in as `USER_EMAIL` (Google, magic link or the 6-digit code). Other accounts and the anon key still see zero rows.
Undo everything with `supabase/sql/couchpilot_rollback.sql`.

## Sync model

- First load reads every job (without descriptions), score, application and the latest 1,500 events.
- New rows in `events` (the pipeline's change log) arrive by Supabase Realtime (remote) or by asking
  `couchpilot serve` for events after the last id every 4 s (local). Each event names a job; the app re-reads just
  those jobs, batched. A `discover` event triggers a full reload. (`jobs` itself is not published to Realtime:
  discovery touches thousands of rows.)
- Remote: a 5-minute poll and a reload on tab focus back that up. Posting text is fetched on demand.

## Local server (`couchpilot serve`, DB_MODE=local)

`couchpilot/server.py`, Python standard library only. `GET /api/dataset`, `/api/jobs?ids=`, `/api/jobs/<id>/description`,
`/api/events?after=`, and `POST /api/jobs/<id>/decision` with the same rules as `couchpilot_decide`
(`couchpilot/decisions.py`, shared with `couchpilot approve`). It listens on 127.0.0.1 only, refuses requests whose
`Host` is not a loopback name (DNS rebinding), and accepts writes only as JSON from a loopback origin, so another
website cannot post decisions through your browser. It refuses to start on a local file that was never copied from
Supabase (`uv run couchpilot db pull --replace`).

## Claude (bring your own key)

- Settings → paste a key → **Test & save** (a free `models.retrieve` call). The key stays in this tab
  (sessionStorage) unless you turn on "Remember on this device" (localStorage).
- Requests go straight from the browser to `api.anthropic.com` (`dangerouslyAllowBrowser`), billed to the key's
  account; it never passes through `couchpilot serve`. The CSP allows only this site, your exact Supabase project and
  the Claude API.
- Default model Claude Opus 5.5 (Sonnet 5.5 and Haiku 5.5 selectable), adaptive thinking, effort low/medium/high.
  Opus and Sonnet requests opt into the server-side refusal fallback (`fallbacks: "default"`).
- Claude's tools are read-only and run in the page over the loaded data. Posting text is wrapped as untrusted
  data. The system prompt forbids inventing facts about you, so outbound text stays within guardrail 6.

## Layout

```
src/
  data/store.tsx        mode, auth gate, loading, live sync (Realtime or polling), optimistic decisions
  lib/runtime.ts        /couchpilot.json: DB_MODE, USER_EMAIL, public Supabase values
  lib/supabase.ts       remote: client, paged reads, couchpilot_decide / couchpilot_whoami RPCs
  lib/local.ts          local: the couchpilot serve API
  lib/claude.ts         SDK client, tools, streaming tool loop, job analyses (lazy-loaded)
  lib/analytics.ts      funnel, series, histogram, families, companies, caps, heatmap, KPIs
  lib/demo.ts           deterministic fictional dataset
  components/           shell, charts, job drawer, command palette (/), UI kit
  pages/                Cockpit, Triage, Jobs, Applications, Constellation, Copilot, Settings, Gate
```

`npm run typecheck` and `npm run build` must pass.
