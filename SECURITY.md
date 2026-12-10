# Security policy

Couchpilot handles CVs, form answers, a logged-in browser profile and, in remote mode, database credentials. Please
report anything that could leak them, submit an application the user didn't approve, or get past a guardrail in
[CLAUDE.md](CLAUDE.md) (for example a job page or email that makes Claude act on its text).

## Reporting

Report privately through GitHub: **Security → Report a vulnerability** on this repository (private vulnerability
reporting). Please don't open a public issue for a security problem.

Include what you did, what happened, and what you expected. You'll get a reply within a week. Fixes go to the `main`
branch; there are no maintained release branches.

## In scope

- Prompt injection from job pages, LinkedIn profiles or emails that changes what Claude Code does
- Anything that sends personal data (CVs, `config/answers.yaml`, `.env`, `data/`) somewhere it shouldn't go
- The dashboard: `couchpilot serve`, the Docker image, the Supabase migrations and RLS policies
- Secrets reaching the browser (`/couchpilot.json` must only ever hold public values)

## Out of scope

- The terms of service of job sites. Using Couchpilot within them is the user's responsibility (see README).
- Problems in Claude Code, Playwright MCP or Supabase themselves: report those upstream.
