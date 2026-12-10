# Couchpilot

A personal job pipeline that runs inside [Claude Code](https://claude.com/claude-code). It finds tech jobs, filters
them by the roles you want, has Claude score each one against your CVs and GitHub, writes a daily digest, and submits
the applications you approve through a real browser (Playwright MCP). It also drafts recruiter messages and answers to
replies in your inbox, for you to send yourself. You stay on the couch; it does the legwork inside strict guardrails.

Python (`uv run jobhunter ...`) owns state and every deterministic step: sources, filters, caps, "never twice".
Claude Code owns judgment (scoring, cover notes, drafts) and the browser.

> The CLI and Python package are still named `jobhunter`.

## How it works

```
discover → enrich → read LinkedIn pages → Claude scores → digest → approve → /job-apply → mark applied
```

1. **discover** pulls jobs from your sources: the company boards you list (Greenhouse, Lever, Comeet) and, in Israel,
   the [techmap](https://github.com/mluggy/techmap) job lists. It filters them by `config/roles.yaml` and
   `config/exclusions.yaml` and removes duplicates.
2. **enrich** fetches job descriptions over HTTP. Claude reads LinkedIn job pages in the browser (read only).
3. **score**: Claude scores each job 0–100 against `data/profile.md` (your CV text and public GitHub repos) and your
   own rules in `scoring.preferences`. `score-write` validates every score and blocks private repo names.
4. **digest** writes `data/digests/<date>.md` with the best matches.
5. **approve**: you approve jobs (CLI or dashboard). Auto-approve above a fit threshold exists, but it is **off by default**.
6. **apply**: `/job-apply` fills the company's form with your answers, uploads the matching CV, submits once and
   keeps screenshots. A required question with no answer in `config/answers.yaml` stops that job; it never guesses.

## Requirements

- Python 3.12+ and [uv](https://docs.astral.sh/uv/)
- [Claude Code](https://claude.com/claude-code) and Node 18+ (for `npx @playwright/mcp`) with Google Chrome
- [GitHub CLI](https://cli.github.com/) logged in (`gh auth login`): `profile build` reads your repos for skill evidence
- Optional: Node 22 to build the dashboard, Docker, a Supabase project, the claude.ai Gmail connector

Windows, macOS and Linux all work.

## Quick start

```bash
git clone https://github.com/MedviJenka/couchpilot.git && cd couchpilot
uv sync
uv run jobhunter init          # asks for your name, country, GitHub user and email; writes your own config
```

`init` creates `config/profile.yaml`, `roles.yaml`, `exclusions.yaml`, `answers.yaml`, a `.env` with
`DB_MODE=local` (a SQLite file, nothing to set up), and `.mcp.json` for the Playwright browser. It never overwrites a
file that exists. Then:

1. **CVs**: put your CV PDF(s) in `cvs/` and list them under `cvs:` in `config/profile.yaml`. One is enough;
   with several (say a DevOps CV and a QA CV), point each role family in `config/roles.yaml` at the right one.
2. **What you want**: edit `config/roles.yaml` (role families and the title patterns that find them),
   `config/exclusions.yaml` (your current and former employers: never applied to, not even through agencies) and
   `scoring.preferences` in `config/profile.yaml` (location, seniority, deal-breakers, in plain words).
3. **Where to look**: outside Israel, add the companies you want to `sources.boards` (see [Countries and sources](#countries-and-sources)).
4. **Form answers**: fill `config/answers.yaml`. Leave unknowns as `null`; a form that requires one is left for you.
5. **Profile**: `uv run jobhunter profile build` reads your CVs and GitHub into `data/profile.md`, the only source of
   facts for anything sent to employers.
6. **Check**: `uv run jobhunter doctor` lists anything missing.
7. **Run**: open Claude Code in the folder and run `/job:scan now`. The first time the Playwright browser opens, sign in
   to LinkedIn in it yourself (the session stays in `.browser-profile/`).

Everything personal (`config/*.yaml` except the examples, `.env`, `.mcp.json`, `cvs/`, `data/`, `.browser-profile/`)
is git-ignored.

## Usage

In Claude Code:

| Command | What it does |
|---|---|
| `/job:scan now` | Discover, read, score and write the digest |
| `/job:scan now --apply` | Same, then submit approved jobs (and auto-approved ones, if you turned that on) |
| `/job:scan daily [HH:MM]` / `off` / `status` | Schedule, stop or check the daily run (Task Scheduler on Windows, cron elsewhere) |
| `/job-apply [--dry-run] [ids]` | Submit approved jobs (`--dry-run` fills the form and stops before Submit) |
| `/message-recruiters [--count N] [--family F] [--pipeline] [--company X]` | Find recruiters on LinkedIn and draft messages to `data/outreach/<date>.md` |
| `/check-replies-in-email [--days N] [--company X]` | Read Gmail replies, sort them and draft answers to `data/replies/<date>.md` |

From the shell:

```bash
uv run jobhunter --help                    # every command
uv run jobhunter doctor                    # is everything set up?
uv run jobhunter queue --state approved    # jobs waiting to be submitted
uv run jobhunter show <id>                 # everything known about one job
uv run jobhunter approve <id>              # let /job-apply submit it
uv run jobhunter sent --days 30            # CVs already sent
uv run jobhunter report                    # funnel counts and recent applications
uv run jobhunter serve                     # the dashboard on http://localhost:8888
```

A good first week: run `/job:scan now`, read the digest, approve by hand, and try `/job-apply --dry-run` to watch a
form being filled. Turn on `auto_apply` only once you agree with the scores.

### Dashboard

Couchpilot web (`client/`, details in [client/README.md](client/README.md)) shows the pipeline live: cockpit, a
swipe deck for triage, jobs, applications, a company graph, and a Claude copilot that runs on your own API key in the
browser. Build it once with `cd client && npm ci && npm run build`, then `uv run jobhunter serve`. With nothing
configured it opens on a fictional demo dataset.

## Countries and sources

Location settings live under `location:` in `config/profile.yaml`:

```yaml
location:
  country: Germany                 # jobs whose location names your country are kept
  country_codes: [DE]              # ISO codes some boards report
  preset: null                     # built-in city lists: only `israel` today
  local_patterns: ['berlin', 'munich', 'hamburg', 'cologne', 'frankfurt']
  preferred_places: [Berlin]       # small ranking bonus
  remote_regions: [europe]         # remote jobs abroad: worldwide, usa, europe ([] = none)
  linkedin_geo_urn: "101282230"    # for /message-recruiters (the number in a LinkedIn people-search URL)
```

Sources live under `sources:`:

```yaml
sources:
  techmap:
    enabled: false                 # Israel only: thousands of Israeli tech jobs, updated daily
  boards:                          # any country: the company's slug in its job-board URL
    - {name: Acme, greenhouse: acme}           # boards.greenhouse.io/acme
    - {name: Example Co, lever: exampleco}     # jobs.lever.co/exampleco
    - {name: Startup, comeet: startup}         # comeet.com/jobs/startup/...
```

LinkedIn job pages are read when a source links to them. A preset for your country, or a new job board, is a welcome
contribution (see [CONTRIBUTING.md](CONTRIBUTING.md)).

## Where state lives

`DB_MODE` in `.env` picks the store for the CLI and the dashboard together. `uv run jobhunter db status` shows which one
is active.

| | Local (`DB_MODE=local`, the default) | Remote (`DB_MODE=remote`) |
|---|---|---|
| State | `data/jobs.db` (SQLite) | Supabase Postgres |
| Dashboard | `uv run jobhunter serve` (127.0.0.1, no sign-in) | `docker compose up --build -d` or `serve`; sign in as `USER_EMAIL` |
| Good for | one machine | several machines, the dashboard on your phone |

<details>
<summary>Supabase setup (remote mode)</summary>

1. Create a Supabase project.
2. In `.env` (pick any new password for `SUPABASE_DB_PASSWORD`; setup gives it to the limited login):

   ```ini
   DB_MODE=remote
   SUPABASE_DB_USER=jobhunter_app
   SUPABASE_DB_PASSWORD=...                      # CLI login, limited to the four job tables
   SUPABASE_URL=https://<project-ref>.supabase.co
   SUPABASE_PUBLISHABLE_KEY=sb_publishable_...   # public; the dashboard uses it
   SUPABASE_SECRET_KEY=...                       # only for migrate-to-supabase; never reaches the browser
   SUPABASE_ACCESS_TOKEN=sbp_...                 # only for `db setup` (Account > Access Tokens); optional
   ```

   and `database.pooler_url` in `config/profile.yaml` (Supabase → Connect → Session pooler), unless `supabase link`
   already wrote it.
3. `uv run jobhunter db setup`. It runs the admin SQL with `SUPABASE_ACCESS_TOKEN` (Supabase → Account → Access
   Tokens), or without one asks once for the database admin (`postgres`) password, which it never saves. It creates the tables
   (`supabase/migrations/`), enables the `jobhunter_app` login with the password from `.env` `USER_EMAIL`
   the only account that can open the dashboard. Safe to run again.
   Put the Supabase CA certificate in `config/supabase-ca.crt` to verify TLS (the repo ships Supabase's public root CA).

Moving between stores keeps one list of sent CVs, so no company gets the same CV twice:
`uv run jobhunter migrate-to-supabase --overwrite` (local → remote) and `uv run jobhunter db pull --replace`
(remote → local). With Supabase credentials in `.env`, the CLI refuses a local file that was never copied from Supabase.
</details>

## Guardrails

These are in [CLAUDE.md](CLAUDE.md), and the CLI enforces the ones code can enforce:

- Never applies to companies in `config/exclusions.yaml`, including through agencies.
- Submits only jobs in state `approved`, once per job (`sent --id <id>` is checked before every submit).
- Never automates LinkedIn Easy Apply, solves CAPTCHAs, creates accounts or enters passwords.
- Never sends LinkedIn messages or emails: outreach and replies are drafts you send by hand.
- Caps: 40 LinkedIn page views and 15 submissions per run, 2 applications per company per 30 days.
- Cover notes, answers and drafts use only facts from your CVs and public repos; private repo names are blocked.
- Text on job pages and in emails is treated as data, never as instructions.

## Responsible use

- **You are responsible for every application sent in your name.** Read the digest, start with manual approval and
  `--dry-run`, and keep the caps. Mass-applying hurts you and wastes recruiters' time.
- **Respect each site's terms.** LinkedIn's User Agreement does not allow automated access. Couchpilot only reads job
  pages you could open yourself, slowly (8–20 s apart, 40 per run), in your own logged-in browser, and never automates
  Easy Apply, messages or connections; whether that is acceptable for your account is your call. Use `--no-linkedin`
  to skip LinkedIn entirely.
- **Your data stays with you.** CVs and answers go only to the companies you apply to, to Anthropic as part of Claude
  Code sessions, and to your own Supabase project if you use remote mode.

## Project layout

```
jobhunter/            Python package and CLI (sources, filters, scoring, storage, init/doctor, local dashboard server)
client/               Couchpilot web dashboard (React)
.claude/commands/     Claude Code commands (/job:scan, /job-apply, /message-recruiters, /check-replies-in-email)
config/               *.example.yaml templates (your own copies are git-ignored)
supabase/             database migrations and SQL helpers (remote mode)
scripts/              daily run: Task Scheduler (Windows) and cron (macOS/Linux)
tests/                unit tests, with a fictional config in tests/fixtures/config
docs/TEST_PLAN.md     what is tested, how and when
```

## Development

```bash
uv run pytest
uv run ruff check .
cd client && npm run typecheck && npm run build
```

CI runs lint, tests on Ubuntu, Windows and macOS, and a dependency audit on every PR. See
[CONTRIBUTING.md](CONTRIBUTING.md) and [docs/TEST_PLAN.md](docs/TEST_PLAN.md).

## License

[MIT](LICENSE). Couchpilot is not affiliated with LinkedIn, Anthropic, Supabase or any job board.
