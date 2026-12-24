---
description: Scan for jobs now (read, score, digest; --apply also submits fit >= 85), or schedule/stop the daily run
argument-hint: "[now | daily [HH:MM] | off | status] [--no-linkedin] [--apply]"
---

Job scan. Arguments: `$ARGUMENTS`. Follow every guardrail in CLAUDE.md. State lives in the store chosen by `DB_MODE` in `.env`
(Supabase or the local SQLite file); the CLI picks it, so every step below works the same in both.
If a `couchpilot` command says the local file was never copied from Supabase, stop and report that: do not work around it.

Pick the mode from the first argument (default `now`).

## `now`: scan right now
Run steps 1–6 below. Skip step 2 with `--no-linkedin`. Step 5 runs **only with `--apply`**; without it nothing is
submitted and the user approves from the digest. The daily scheduled run is `/cpilot:scan now --apply`.

### 1. Discover and fetch descriptions
Run `uv run couchpilot discover`, then `uv run couchpilot enrich`. Keep their summary lines for the final report.

### 2. Read LinkedIn postings (skip if `--no-linkedin`)
Get the queue: `uv run couchpilot queue --state needs-description --source linkedin --json`. It is already
capped at today's remaining LinkedIn page views and ordered best-first. LinkedIn views are one budget per local day,
shared by this step, `/cpilot:apply` and `/cpilot:message-recruiters`.

For each item, in order:
0. Run `uv run couchpilot linkedin-view --job <id>` immediately before opening the page. It waits out the minimum gap
   since the previous view and logs this one. If it prints `LINKEDIN CAP REACHED`, **stop reading LinkedIn for this
   run** and go on to step 3.
1. Open `item.url` in a **new tab** (`browser_tabs` with `action: "new"` and `url`), never `browser_navigate` in
   the current one, so the user can review earlier postings without pressing Back. If the user closes a tab
   (the page goes blank, or the browser reports no open page) before you have read it, the user has judged the job
   not relevant: run `uv run couchpilot reject <id>`, skip it and go on.
2. `browser_evaluate` with the extractor function below.
3. If `blocked` is true (login wall, checkpoint, CAPTCHA, "unusual activity"), **stop reading LinkedIn for
   this run**. Note "LinkedIn needs a manual login in the Playwright browser" for the final report, and go on to step 3.
4. If `description` is empty but the page isn't blocked, take one `browser_snapshot` and read the
   "About the job" text yourself.
5. Record `{id, description, apply_type, apply_url, workplace, city, company}`:
   - `apply_type` is `closed` if `closed` is true, `easy_apply` if `easy_apply` is true, `external` if
     `apply_button` is non-empty, otherwise `unknown`.
   - `apply_url` stays null. It is only known after clicking, and this step never clicks Apply.
6. Wait a random 8–20 seconds (`browser_wait_for` with `time`) before the next page (`linkedin-view` enforces the
   8 s minimum, never skip the random wait).

After every 10 items, and at the end, Write the collected objects as a JSON list to
`data/tmp/linkedin-<HHMMSS>.json`, then run `uv run couchpilot ingest-description --file <that file>`.

This step only reads. Never click Apply, Easy Apply, Follow, Save or anything else on LinkedIn here.

Extractor for `browser_evaluate`:
```js
() => {
  const q = (s) => document.querySelector(s);
  const t = (el) => (el ? el.innerText.trim() : "");
  const path = location.pathname + location.search;
  const blocked = /authwall|checkpoint|login|signup|captcha/i.test(path) ||
    !!q("form.login__form, .authwall-join-form, #captcha-internal, iframe[src*='captcha']");
  const top = q(".job-details-jobs-unified-top-card__container--two-pane, .jobs-unified-top-card, .top-card-layout, .job-view-layout") || document.body;
  // Class-based selectors first; LinkedIn's newer layout has none of them, so fall back to the "About the job" block.
  const aboutJob = () => {
    const hs = [...document.querySelectorAll("h1,h2,h3,span,div")]
      .filter((e) => /^(About the job|אודות המשרה)$/i.test(e.innerText?.trim()));
    for (const h of hs) {
      let el = h;
      for (let i = 0; i < 6 && el; i++) { el = el.parentElement; const tx = t(el); if (tx.length > 300) return tx; }
    }
    return "";
  };
  const description = t(q("#job-details")) || t(q(".jobs-description__content")) || t(q(".jobs-box__html-content")) ||
    t(q(".show-more-less-html__markup")) || t(q(".description__text")) || aboutJob();
  const btn = q(".jobs-apply-button--top-card button, button.jobs-apply-button, .jobs-apply-button, .jobs-s-apply button") ||
    [...document.querySelectorAll("button,a")].find((b) =>
      /^(Easy Apply|Apply|הגשת מועמדות|הגשה קלה)/i.test((b.innerText || b.getAttribute("aria-label") || "").trim()));
  const apply_button = btn ? (t(btn) || btn.getAttribute("aria-label") || "apply") : "";
  const easy_apply = /easy apply|הגשה קלה|הגשת מועמדות קלה/i.test(apply_button + " " + (btn?.getAttribute("aria-label") || ""));
  const closed = !btn && /no longer accepting applications|לא מקבל(ת)? מועמדויות/i.test(t(top) + " " + description.slice(0, 500));
  const company = t(q(".job-details-jobs-unified-top-card__company-name, .jobs-unified-top-card__company-name, .topcard__org-name-link")) ||
    (document.title.split("|")[1] || "").trim();
  const meta = t(top).slice(0, 600);
  const wp = (meta.match(/\b(Remote|Hybrid|On-site)\b/) || [])[1] || null;
  return { url: location.href, blocked, closed, company, workplace: wp, meta, apply_button, easy_apply,
           description: description.slice(0, 12000) };
}
```

### 3. Score
Read `data/profile.md`, `config/roles.yaml` (`families`: `priority`, `label`, `cv`) and `config/profile.yaml`
(`candidate.years_experience`, `candidate.home_city`, `location`, `scoring.preferences`, `auto_apply`) once. Then loop. Run `uv run couchpilot queue --state unscored --json` and score every
job it returns. Stop when the queue is empty or you have scored 120 jobs this run.

For each job, produce:
```json
{"job_id": 0, "fit": 0, "role_family": "", "cv_variant": "", "seniority_ok": true,
 "location_note": "", "must_have_gaps": [], "why": "", "cover_note": ""}
```
- **fit (0–100)**:
  - skill evidence match against the CV facts and GitHub skill table (40)
  - role-family priority: the family's `priority` in `config/roles.yaml` (1.0 = full points) (20)
  - seniority fit for `candidate.years_experience` years; roles that require clearly more (staff/principal, or several
    more years than the user has) lower this (15)
  - location: follow `scoring.preferences` in profile.yaml first. Without preferences: remote, and hybrid or onsite near
    `candidate.home_city`, score well; onsite far away scores lower, but anywhere in `location.country` is acceptable.
    Fully remote jobs open in one of `location.remote_regions` are acceptable and score like local remote, unless the
    posting requires being located in, or authorized to work in, a country the user isn't in (work authorization,
    residency, a state, or a timezone overlap the user can't meet): note it in `must_have_gaps` and score it lower.
    Onsite or hybrid jobs abroad do not fit (15)
  - hard requirements the user clearly lacks (a degree marked mandatory, a language, a specific clearance, deep research) (10)
- Apply every line of `scoring.preferences`; they are the user's own rules (deal-breakers, places, kinds of company).
- Be honest. With `auto_apply.enabled`, a score of `auto_apply.min_fit` (default 85) or more is submitted
  automatically, so reserve it for jobs where the user meets the core requirements.
- **role_family**: one of the keys of `families` in `config/roles.yaml`.
- **cv_variant**: one of the keys of `cvs` in `config/profile.yaml`; normally the family's `cv`. When the user has several
  CVs, pick the one that matches what the job emphasizes.
- **why**: at most 2 sentences. **must_have_gaps**: short phrases.
- **cover_note**: at most 120 words, first person, in English (in the posting's language only if it is not English
  and the user speaks it, per `languages` in `uv run couchpilot answers`).
  Use facts from the CV text and public repos only (guardrail 6). Name 2–3 concrete matches to the posting.
  No clichés and no greeting line.

Write the list to `data/tmp/scores-<HHMMSS>.json` and run `uv run couchpilot score-write --file <that file>`.
If it prints `REJECTED` lines, fix only those items and submit them again.

### 4. Digest
Run `uv run couchpilot digest`.

### 5. Auto-apply (only with `--apply`)
Run `uv run couchpilot auto-approve`. If `uv run couchpilot queue --state approved --json` returns anything
(auto-approved or approved by the user earlier), Read `.claude/commands/cpilot/apply.md` and follow it for those jobs
(real submissions, not a dry run). Then run `uv run couchpilot digest` again.

### 6. Report
Report in a few lines:
- new jobs found, LinkedIn pages read, jobs scored
- the top 5 matches as `#id fit company: title`
- jobs auto-applied
- anything that needs the user (needs_input questions, Easy Apply list, LinkedIn login)
- CVs already sent in the last 30 days (`uv run couchpilot sent --days 30`)
- the digest path

## `daily [HH:MM]`: run the scan every day
- **Windows:** `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/register-task.ps1 -At <HH:MM>` (default
  `12:30`). The "Couchpilot Daily" task runs `scripts/daily.ps1` while the user is logged on.
- **macOS / Linux:** `sh scripts/schedule-cron.sh install <HH:MM>` (default `12:30`). The crontab line runs
  `scripts/daily.sh`.

Both run `/cpilot:scan now --apply` (scan, then submit approved jobs and, if `auto_apply.enabled`, jobs at or above
`auto_apply.min_fit`). Report the time it was registered for and the log folder `data/logs/`.

## `off`: stop the daily scan
- Windows: `powershell -NoProfile -Command "Unregister-ScheduledTask -TaskName 'Couchpilot Daily' -Confirm:$false"`.
- macOS / Linux: `sh scripts/schedule-cron.sh remove`.

## `status`
- Windows: `powershell -NoProfile -Command "Get-ScheduledTask -TaskName 'Couchpilot Daily' | Get-ScheduledTaskInfo | Format-List LastRunTime,LastTaskResult,NextRunTime"`.
- macOS / Linux: `sh scripts/schedule-cron.sh status`.

Say "not scheduled" if there is none, then run `uv run couchpilot report` and `uv run couchpilot sent --days 7`.
