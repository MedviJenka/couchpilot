import { DEFAULT_COMPANY_CAP, type Application, type Dataset, type Job, type JobState, type PipelineEvent, type Score } from "./types";

/**
 * Demo data: a fictional pipeline (made-up companies, generated text) shaped like the real one, so the dashboard can be
 * explored before Supabase is connected. Deterministic for a given day. Nothing here is real.
 */

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COMPANIES = [
  "Quillstone", "Arava Robotics", "Bluefin Logic", "Carmel Compute", "Driftwood AI", "Ember Mesh", "Fennec Security",
  "Galilee Grid", "Halcyon Ops", "Ibis Telemetry", "Kinneret Cloud", "Lark Aerial", "Mitzpe Data", "Opal Insights",
  "Pomelo Pay", "Quartz Sky", "Ramon Avionics", "Sabra Stack", "Tidal Forge", "Umbra Labs", "Vireo Health",
  "Wadi Systems", "Yarden Robotics", "Zohar Quantum", "Acacia Agents", "Basalt Platform", "Citrine Bio",
  "Eilat Edge", "Fig Tree Labs", "Granite Flow", "Hoopoe Drones", "Iris Vision", "Kite Autonomy", "Loom Logic",
  "Myrtle Metrics", "Nectar Commerce", "Olive Ops", "Pine Ledger", "Ridge Runtime", "Sumac Security",
  "Terebinth Tech", "Verbena AI", "Willow Works", "Xenon Flight", "Ziv Automation", "Cypress Signal",
  "Dune Relay", "Marble Cloud", "Saffron Systems", "Tamarisk Labs",
];

const TITLES: Record<string, string[]> = {
  ai_agent: ["AI Engineer", "Senior AI Agents Engineer", "Applied AI Engineer", "LLM Platform Engineer", "GenAI Developer", "Agentic Systems Engineer"],
  fde_solutions: ["Forward Deployed Engineer", "Solutions Engineer", "AI Deployment Engineer", "Customer Engineer", "Integrations Engineer"],
  qa_sdet: ["Senior Automation Engineer", "SDET", "QA Automation Engineer", "Test Infrastructure Engineer", "Software Engineer in Test"],
  devops_platform: ["DevOps Engineer", "Platform Engineer", "Site Reliability Engineer", "Cloud Infrastructure Engineer", "Senior DevOps Engineer"],
  devex_tools: ["Developer Productivity Engineer", "Internal Tools Engineer", "Engineering Productivity Engineer"],
  uav_aero: ["UAV Flight Test Engineer", "Autonomy Test Engineer", "Flight Software Integration Engineer"],
  python_backend: ["Python Backend Developer", "Backend Engineer (Python)", "Full Stack Engineer", "Senior Python Developer"],
};
const FAMILY_WEIGHTS: [string, number][] = [
  ["python_backend", 30], ["ai_agent", 16], ["devops_platform", 14], ["fde_solutions", 12], ["qa_sdet", 9], ["uav_aero", 3], ["devex_tools", 2],
];
const FILTERED_TITLES = [
  "Frontend Developer", "Product Manager", "Data Scientist", "Embedded Software Engineer", "Sales Manager", "Marketing Lead",
  "Java Developer", "Team Lead, Backend", "FP&A Analyst", "Hardware Design Engineer", "iOS Developer", "Recruiter", "VP R&D",
  "Firmware Engineer", "UX Designer", "Account Executive",
];
const CITIES = ["Tel Aviv", "Herzliya", "Haifa", "Be'er Sheva", "Jerusalem", "Ra'anana", "Petah Tikva", "Rehovot", "Netanya", "Yokneam"];
const WORKPLACES = ["Hybrid", "Hybrid", "Hybrid", "On-site", "Remote"];
const SKILLS = ["Python", "Playwright", "CrewAI agents", "FastAPI", "CI/CD pipelines", "Docker", "Kubernetes", "pytest", "LLM tooling", "AWS", "Claude Code", "Supabase"];
const GAPS = ["Go", "Kubernetes operators", "Rust", "5+ years Java", "Terraform at scale", "Security clearance", "C++", "Spark", "Hebrew-only interviews", "Kafka"];
const CV_FOR: Record<string, string> = {
  ai_agent: "ai", fde_solutions: "fde", qa_sdet: "sdet", devops_platform: "devops", devex_tools: "ai", uav_aero: "uav", python_backend: "ai",
};

function homeFamily(company: string): string {
  let h = 0;
  for (const ch of company) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return weighted(mulberry32(h), FAMILY_WEIGHTS);
}

function pick<T>(r: () => number, xs: readonly T[]): T {
  return xs[Math.floor(r() * xs.length)];
}
function weighted(r: () => number, ws: [string, number][]): string {
  const total = ws.reduce((s, [, w]) => s + w, 0);
  let x = r() * total;
  for (const [k, w] of ws) if ((x -= w) < 0) return k;
  return ws[0][0];
}
function gauss(r: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}
function iso(t: number): string {
  return new Date(t).toISOString().replace(/\.\d{3}Z$/, "+00:00");
}
function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}

const DAY = 86_400_000;
const HOUR = 3_600_000;

export function buildDemoDataset(): Dataset {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const r = mulberry32(Number(today.getTime() / DAY) | 0);
  const now = Date.now();

  const jobs: Job[] = [];
  const scores: Score[] = [];
  const applications: Application[] = [];
  const events: PipelineEvent[] = [];
  let id = 1000;
  let appId = 1;
  const companyApplied = new Map<string, number>();

  const addEvent = (ts: number, job_id: number | null, event: string, detail: string | null) =>
    events.push({ id: 0, ts: iso(Math.min(ts, now - 60_000)), job_id, event, detail });

  const DAYS = 63;
  for (let d = DAYS; d >= 0; d--) {
    const runAt = today.getTime() - d * DAY + 7 * HOUR + Math.floor(r() * 50) * 60_000;
    if (runAt > now) continue;
    const ramp = 0.55 + 0.45 * (1 - d / DAYS);
    const nActive = Math.round((9 + r() * 10) * ramp);
    const nFiltered = Math.round((20 + r() * 18) * ramp);
    let seen = 0;

    for (let i = 0; i < nFiltered; i++) {
      const company = pick(r, COMPANIES);
      const title = pick(r, FILTERED_TITLES);
      id++;
      seen++;
      jobs.push(baseJob(id, company, title, null, "filtered_out", runAt, r, now, "title filter"));
    }

    for (let i = 0; i < nActive; i++) {
      id++;
      seen++;
      const company = pick(r, COMPANIES);
      const family = r() < 0.7 ? homeFamily(company) : weighted(r, FAMILY_WEIGHTS);
      const title = ((r() < 0.35 ? "Senior " : "") + pick(r, TITLES[family])).replace(/^Senior Senior /, "Senior ");
      const age = (now - runAt) / DAY;
      const job = baseJob(id, company, title, family, "candidate", runAt, r, now, null);
      jobs.push(job);

      // How far did it get? Older jobs had more time to move through the pipeline.
      if (age > 4 && r() < 0.14) {
        job.state = "closed";
        job.state_reason = "not listed for 3+ days";
        continue;
      }
      if (age < 0.4 && r() < 0.7) continue; // today's batch: mostly still candidates
      if (r() < 0.36) continue; // stays a candidate (LinkedIn page not read yet)

      const describedAt = runAt + (1 + r() * 10) * HOUR;
      if (describedAt > now) continue;
      job.state = "described";
      addEvent(describedAt, id, "state:described", null);
      if (age < 0.6 && r() < 0.5) continue;

      let fit = Math.round(66 + gauss(r) * 13 + (family === "ai_agent" || family === "qa_sdet" ? 5 : 0));
      fit = Math.max(22, Math.min(97, fit));
      const scoredAt = describedAt + (0.5 + r() * 20) * HOUR;
      if (scoredAt > now) continue;
      const nGaps = fit > 85 ? Math.floor(r() * 2) : 1 + Math.floor(r() * 3);
      const gaps = Array.from({ length: nGaps }, () => pick(r, GAPS)).filter((g, k, a) => a.indexOf(g) === k);
      const s1 = pick(r, SKILLS);
      const s2 = pick(r, SKILLS.filter((s) => s !== s1));
      scores.push({
        job_id: id,
        fit,
        role_family: family,
        cv_variant: CV_FOR[family],
        seniority_ok: r() < 0.88 ? 1 : 0,
        location_note: job.workplace === "Remote" ? "Remote" : `${job.workplace}, ${job.city}`,
        must_have_gaps: JSON.stringify(gaps),
        why:
          fit >= 80
            ? `Strong overlap: ${s1} and ${s2} are core to the role, and the ${CV_FOR[family]} CV covers the scope directly.`
            : fit >= 60
              ? `Good overlap on ${s1}; ${gaps[0] ?? "some stack details"} would need a ramp-up.`
              : `Partial match: role leans on ${gaps.join(" and ") || "a different stack"}.`,
        cover_note: `Hi ${company} team, I build reliable ${family === "qa_sdet" ? "test automation" : "Python and agent"} systems with ${s1} and ${s2}. Your ${title} role lines up with what I ship day to day, and I would be glad to talk. (Demo text.)`,
        scored_at: iso(Math.min(scoredAt, now - 120_000)),
      });
      job.state = "scored";
      job.state_reason = `fit ${fit}`;
      job.role_family = family;
      addEvent(scoredAt, id, "state:scored", `fit ${fit}`);

      // Decisions and apply attempts, mostly in the last two weeks.
      const recent = age < 15;
      const capUsed = companyApplied.get(job.company_norm) ?? 0;
      if (fit >= 85 && recent && capUsed < 2 && job.apply_type !== "easy_apply" && r() < 0.8 && scoredAt + 0.2 * HOUR < now) {
        const approvedAt = scoredAt + 0.2 * HOUR;
        addEvent(approvedAt, id, "state:approved", `auto-approved (fit ${fit} >= 85)`);
        addEvent(approvedAt, id, "auto_approved", String(fit));
        attempt(job, approvedAt, true);
      } else if (fit >= 72 && recent && capUsed < 2 && r() < 0.22 && scoredAt + 22 * HOUR < now) {
        const approvedAt = scoredAt + (2 + r() * 20) * HOUR;
        addEvent(approvedAt, id, "state:approved", null);
        attempt(job, approvedAt, false);
      } else if (fit < 60 && r() < 0.25 && scoredAt + 5 * HOUR < now) {
        job.state = "rejected";
        job.state_reason = "rejected by you";
        addEvent(scoredAt + 5 * HOUR, id, "state:rejected", "rejected by you");
      }
    }
    addEvent(runAt, null, "discover", JSON.stringify({ seen: 2400 + Math.floor(r() * 300), new: seen, dry_run: false }));
  }

  function attempt(job: Job, approvedAt: number, auto: boolean) {
    const at = approvedAt + (0.3 + r() * 10) * HOUR;
    if (at > now - 30 * 60_000) {
      job.state = "approved";
      job.state_reason = auto ? "auto-approved" : null;
      return;
    }
    const roll = r();
    let status: JobState = "applied";
    let note: string | null = null;
    if (job.apply_type === "easy_apply") {
      status = "easy_apply_manual";
      note = "LinkedIn Easy Apply";
    } else if (roll < 0.1) {
      status = "needs_manual";
      note = "CAPTCHA on the application form";
    } else if (roll < 0.16) {
      status = "needs_input";
      note = "Required question: notice period in days";
    } else if (roll < 0.19) {
      status = "failed";
      note = "Form did not confirm submission";
    }
    const cv = scores.find((s) => s.job_id === job.id)?.cv_variant ?? null;
    applications.push({
      id: appId++,
      job_id: job.id,
      status,
      company_norm: job.company_norm,
      cv_variant: cv,
      evidence: status === "applied" ? `data/screens/${job.id}-confirmation.png` : null,
      note,
      created_at: iso(at),
    });
    job.state = status;
    job.state_reason = note;
    job.updated_at = iso(at);
    if (status === "applied") companyApplied.set(job.company_norm, (companyApplied.get(job.company_norm) ?? 0) + 1);
    addEvent(at, job.id, `state:${status}`, note);
  }

  events.sort((a, b) => a.ts.localeCompare(b.ts));
  events.forEach((e, i) => (e.id = i + 1));
  return { jobs, scores, applications, events: events.slice(-1500), policy: { max_apps_per_company_30d: DEFAULT_COMPANY_CAP } };
}

function baseJob(
  id: number,
  company: string,
  title: string,
  family: string | null,
  state: JobState,
  runAt: number,
  r: () => number,
  now: number,
  reason: string | null,
): Job {
  const roll = r();
  const source = roll < 0.7 ? "techmap" : roll < 0.82 ? "comeet" : roll < 0.92 ? "greenhouse" : "lever";
  const linkedin = source === "techmap" && r() < 0.85;
  const url = linkedin
    ? `https://www.linkedin.com/jobs/view/${4100000000 + id}/`
    : source === "comeet"
      ? `https://www.comeet.com/jobs/${slug(company)}/${id}`
      : source === "greenhouse"
        ? `https://boards.greenhouse.io/${slug(company)}/jobs/${7000000 + id}`
        : source === "lever"
          ? `https://jobs.lever.co/${slug(company)}/${id}`
          : `https://careers.${slug(company)}.example/jobs/${id}`;
  const applyType = linkedin ? (r() < 0.3 ? "easy_apply" : r() < 0.8 ? "external" : "unknown") : "direct";
  const lastSeen = Math.min(now, runAt + Math.floor(r() * 6) * DAY);
  return {
    id,
    url,
    source,
    ats: linkedin ? "linkedin" : source === "techmap" ? "other" : source,
    company,
    company_norm: company.toLowerCase(),
    title,
    title_norm: title.toLowerCase(),
    level: /senior/i.test(title) ? "Senior" : "Mid",
    city: pick(r, CITIES),
    category: family ? "software" : pick(r, ["software", "data-science", "hardware", "qa"]),
    workplace: pick(r, WORKPLACES),
    linkedin_id: linkedin ? String(4100000000 + id) : null,
    apply_url: linkedin ? null : url,
    apply_type: applyType,
    role_family: family,
    prerank: Math.round((family ? 0.5 + r() * 0.6 : r() * 0.3) * 100) / 100,
    state,
    state_reason: reason,
    first_seen: iso(runAt),
    last_seen: iso(lastSeen),
    updated_at: iso(runAt),
  };
}

export function demoDescription(job: Job): string {
  return [
    `${job.company} is hiring a ${job.title} (${job.city ?? "Israel"}, ${job.workplace ?? "Hybrid"}).`,
    "",
    "What you'll do",
    "- Design, build and run production services and automation in Python.",
    "- Work with product and customers to turn fuzzy problems into shipped systems.",
    "- Own reliability: tests, CI/CD, observability.",
    "",
    "What we're looking for",
    "- 4+ years of hands-on engineering experience.",
    "- Strong Python; experience with cloud infrastructure and containers.",
    "- Bonus: LLM / agent frameworks, test automation at scale.",
    "",
    "(Demo description: this company and posting are fictional.)",
  ].join("\n");
}
