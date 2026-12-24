# Contributing to Couchpilot

Thanks for helping. Couchpilot is small: a Python CLI (`couchpilot/`), Claude Code commands (`.claude/commands/`),
a React dashboard (`client/`) and Supabase migrations (`supabase/`).

## Set up

```bash
uv sync                      # Python 3.12+ and uv
uv run couchpilot init --yes  # your own config/*.yaml, .env and .mcp.json (all git-ignored)
cd client && npm ci          # only if you work on the dashboard (Node 22)
```

## Before you open a pull request

```bash
uv run pytest                # tests read the fictional config in tests/fixtures/config, never yours
uv run ruff check .
cd client && npm run typecheck && npm run build   # if you touched client/
```

- Keep changes focused, and add or update tests for behavior changes (`docs/TEST_PLAN.md` lists what is covered).
- New config keys go into the matching `config/*.example.yaml` with a comment, and into `tests/fixtures/config/` if
  tests need them. Old keys keep working, or `couchpilot doctor` explains what to change.
- The guardrails in [CLAUDE.md](CLAUDE.md) are the product. A change that weakens one (caps, exclusions, "approved
  only", no Easy Apply, no CAPTCHAs, no sending email or LinkedIn messages) needs a very good reason in the PR.
- Pull requests go to `main`.

## Never commit personal data

No CVs, real names, phone numbers, emails, employers, `data/`, `.env`, `.mcp.json` or your own
`config/{profile,answers,roles,exclusions}.yaml`. Test data uses fictional people and companies (Alex Example,
Initech, Globex). `tests/test_privacy.py` fails on real-looking emails, Supabase project refs and home-folder paths
in tracked files; list your own strings (name, phone, employers) in the git-ignored `config/personal-patterns.txt`
and it checks those too.

## Adding a country or a job source

- A country: a built-in preset in `PRESETS` in `couchpilot/sources/ats.py` (city regex, ISO codes, LinkedIn geoUrn),
  with a test in `tests/test_sources.py`. Users can always do without one through `location.local_patterns`.
- A job board (Ashby, Workable, ...): a fetcher next to the Greenhouse and Lever ones in `couchpilot/sources/ats.py`, a
  key in `sources.boards`, `detect_ats` in `couchpilot/urls.py`, and tests on a saved JSON sample (no live HTTP in tests).

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
