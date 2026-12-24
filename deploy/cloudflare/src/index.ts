import { neon } from "@neondatabase/serverless";

interface Env {
  DATABASE_URL?: string;
}

const BOARDS = [
  ["greenhouse", "airbnb", "Airbnb"],
  ["greenhouse", "anthropic", "Anthropic"],
  ["greenhouse", "asana", "Asana"],
  ["greenhouse", "cloudflare", "Cloudflare"],
  ["greenhouse", "discord", "Discord"],
  ["greenhouse", "figma", "Figma"],
  ["greenhouse", "mercury", "Mercury"],
  ["greenhouse", "ramp", "Ramp"],
  ["greenhouse", "stripe", "Stripe"],
  ["greenhouse", "vercel", "Vercel"],
  ["ashby", "linear", "Linear"],
  ["ashby", "notion", "Notion"],
  ["ashby", "perplexity", "Perplexity"],
  ["ashby", "replit", "Replit"],
  ["ashby", "supabase", "Supabase"],
  ["ashby", "webflow", "Webflow"],
] as const;

const KEYWORDS = [
  "account management", "accounting", "analytics", "android", "artificial intelligence",
  "aws", "brand", "business development", "cloud", "communications", "content",
  "customer experience", "customer success", "customer support", "data", "design",
  "engineering", "finance", "growth", "human resources", "ios", "java", "javascript",
  "legal", "machine learning", "management", "marketing", "operations", "partnerships",
  "people", "product", "program management", "project management", "python", "react",
  "recruiting", "research", "rust", "sales", "security", "software", "support",
  "typescript", "ux", "writing",
];

type Job = {
  id: string; company: string; role: string; location: string; remote: boolean;
  skills: string[]; pitch: string; apply_url: string; source: "greenhouse" | "ashby";
};

function plain(value: unknown, limit = 320): string {
  const text = String(value ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/\s+/g, " ").trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, limit).replace(/\s+\S*$/, "").replace(/[.,;:]+$/, "")}…`;
}

function keywords(title: string, categories: string[], description: string): string[] {
  const text = `${title} ${categories.join(" ")} ${description}`.toLowerCase();
  return [...new Set([
    ...KEYWORDS.filter((word) => text.includes(word)),
    ...categories.map((item) => plain(item, 80)).filter(Boolean),
  ])].slice(0, 12);
}

async function normalize(provider: "greenhouse" | "ashby", raw: Record<string, any>, board: string, company: string): Promise<Job | null> {
  const externalId = String(raw.id ?? "").trim();
  const role = plain(raw.title, 160);
  const applyUrl = String(provider === "greenhouse" ? raw.absolute_url : raw.applyUrl || raw.jobUrl || "").trim();
  if (!externalId || !role || !applyUrl || (provider === "ashby" && raw.isListed === false)) return null;

  let location = "Location not listed";
  let remote = false;
  let categories: string[] = [];
  let description = "";
  if (provider === "greenhouse") {
    location = plain(raw.location?.name, 140) || location;
    categories = [raw.metadata, raw.departments, raw.offices].flatMap((items: any) =>
      Array.isArray(items) ? items.map((item: any) => item?.value || item?.name).filter(Boolean) : [],
    );
    description = plain(raw.content, 5000);
    remote = location.toLowerCase().includes("remote");
  } else {
    const locations = [raw.location, ...(Array.isArray(raw.secondaryLocations) ? raw.secondaryLocations : [])]
      .map((item: any) => typeof item === "object" ? item?.location || item?.name || "" : String(item ?? ""))
      .filter(Boolean);
    location = plain(locations.join(", "), 140) || location;
    categories = [raw.department, raw.team, raw.employmentType].filter(Boolean);
    description = plain(raw.descriptionPlain || raw.descriptionHtml, 5000);
    remote = raw.isRemote === true || String(raw.isRemote).toLowerCase() === "true" ||
      String(raw.workplaceType || "").toLowerCase().includes("remote") || location.toLowerCase().includes("remote");
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(externalId));
  const suffix = [...new Uint8Array(digest)].slice(0, 16).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const id = `ing_${provider}_${board}_${suffix}`;
  return {
    id, company, role, location, remote,
    skills: keywords(role, categories, description),
    pitch: plain(description) || `${role} role at ${company}. Open the employer listing for full details.`,
    apply_url: applyUrl, source: provider,
  };
}

async function syncBoard(sql: ReturnType<typeof neon>, provider: "greenhouse" | "ashby", board: string, company: string) {
  const url = provider === "greenhouse"
    ? `https://boards-api.greenhouse.io/v1/boards/${board}/jobs?content=true`
    : `https://api.ashbyhq.com/posting-api/job-board/${board}`;
  let response: Response | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    response = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "KandidJobFeed/1.0" } });
    if (response.ok) break;
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (!response?.ok) throw new Error(`${provider}/${board} returned HTTP ${response?.status ?? "no response"}`);
  const payload = await response.json() as { jobs?: Record<string, any>[] };
  if (!Array.isArray(payload.jobs)) throw new Error(`${provider}/${board} response has no jobs array`);
  const normalized = await Promise.all(payload.jobs.map((raw) => normalize(provider, raw, board, company)));
  const jobs = normalized.filter((job): job is Job => job !== null);
  const prefix = `ing_${provider}_${board}_`;
  if (jobs.length) {
    await sql.query(
      `INSERT INTO jobs (id, company, role, location, remote, salary_min_lpa, salary_max_lpa, skills, pitch, perks, apply_url, source, active)
       SELECT x.id, x.company, x.role, x.location, x.remote, NULL, NULL, x.skills, x.pitch, '[]'::jsonb, x.apply_url, x.source, true
       FROM jsonb_to_recordset($1::jsonb) AS x(id text, company text, role text, location text, remote boolean, skills jsonb, pitch text, apply_url text, source text)
       ON CONFLICT (id) DO UPDATE SET company=EXCLUDED.company, role=EXCLUDED.role, location=EXCLUDED.location,
         remote=EXCLUDED.remote, skills=EXCLUDED.skills, pitch=EXCLUDED.pitch, apply_url=EXCLUDED.apply_url,
         source=EXCLUDED.source, active=true`,
      [JSON.stringify(jobs)],
    );
    await sql.query("UPDATE jobs SET active=false WHERE left(id, $1)= $2 AND NOT (id = ANY($3::text[]))", [prefix.length, prefix, jobs.map((job) => job.id)]);
  } else {
    await sql.query("UPDATE jobs SET active=false WHERE left(id, $1)= $2", [prefix.length, prefix]);
  }
  return jobs.length;
}

async function syncAll(databaseUrl: string) {
  const sql = neon(databaseUrl);
  let total = 0;
  let successful = 0;
  const errors: string[] = [];
  for (const [provider, board, company] of BOARDS) {
    try {
      total += await syncBoard(sql, provider, board, company);
      successful++;
    } catch (error) {
      errors.push(`${provider}/${board}: ${error instanceof Error ? error.message : "feed failed"}`);
    }
  }
  console.log(JSON.stringify({ event: "daily_job_sync", total, successful, boards: BOARDS.length, errorCount: errors.length }));
  if (successful === 0) throw new Error("All employer job feeds failed");
  return { total, successful, errors };
}

export default {
  async fetch(_request: Request, env: Env): Promise<Response> {
    const configured = Boolean(env.DATABASE_URL && !env.DATABASE_URL.includes("placeholder"));
    return Response.json({ ok: configured, configured, schedule: "daily at 03:17 UTC", boards: BOARDS.length }, { status: configured ? 200 : 503 });
  },
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    if (!env.DATABASE_URL || env.DATABASE_URL.includes("placeholder")) {
      console.error("Daily job sync skipped: DATABASE_URL secret is not configured.");
      return;
    }
    await syncAll(env.DATABASE_URL);
  },
} satisfies ExportedHandler<Env>;
