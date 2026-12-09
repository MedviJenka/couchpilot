## What and why

## How it was tested

- [ ] `uv run pytest` and `uv run ruff check .` pass
- [ ] `cd client && npm run typecheck && npm run build` pass (if `client/` changed)
- [ ] New config keys are in `config/*.example.yaml` (and `tests/fixtures/config/` if tests need them)
- [ ] No personal data: no real names, emails, phone numbers, employers, CVs, `.env` or `data/` files
- [ ] Every guardrail in `CLAUDE.md` still holds
