/**
 * Apply adapters — one per ATS. We deliberately target direct company
 * career pages / ATS forms (Greenhouse, Lever, Ashby) and skip the big
 * job boards (LinkedIn/Indeed automation gets accounts banned).
 *
 * APPLY_MODE=simulate (default): never touches a real site; logs the steps
 * a real run would take. Nothing is marked submitted in this mode.
 *
 * APPLY_MODE=live-cloud: real submission through Browser Use Cloud
 * (BROWSER_USE_API_KEY required). Marked submitted only when the run reports
 * an on-page SUBMISSION_CONFIRMED marker.
 */
import { applyWithBrowserUse } from "./browser-use";

export interface ApplyInput {
  applyUrl: string;
  source: string;
  company: string;
  role: string;
  userName: string;
  userEmail: string;
  coverNote: string;
  resumeText: string;
  resumeUrl: string;
  linkedinUrl: string;
  githubUrl: string;
  portfolioUrl: string;
  headline: string;
  summary: string;
  location: string;
  skills: string[];
  projects: { id?: string; title: string; description?: string; tech?: string[]; link?: string; date?: string }[];
  experience: { id?: string; role: string; company?: string; location?: string; startDate?: string; endDate?: string; bullets?: string[] }[];
  education: { id?: string; school?: string; degree?: string; field?: string; startDate?: string; endDate?: string; description?: string }[];
  certifications: { id?: string; name?: string; issuer?: string; date?: string; link?: string }[];
}

export interface ApplyResult {
  ok: boolean;
  logs: string[];
  error?: string;
  otpRequired?: boolean;
  otpSender?: string;
  runId?: string;
  confirmation?: string;
  rawResult?: string;
}

interface AtsAdapter {
  name: string;
  matches: (source: string, url: string) => boolean;
  submit: (input: ApplyInput) => Promise<ApplyResult>;
}

function simulated(name: string): AtsAdapter["submit"] {
  return async (input) => {
    const logs = [
      `[${name}] Opening ${input.applyUrl}`,
      `[${name}] Filling name/email/links for ${input.userName}`,
      input.resumeText || input.resumeUrl
        ? `[${name}] Attaching resume (${input.resumeText ? `${input.resumeText.length} chars of resume text` : input.resumeUrl})`
        : `[${name}] No resume on profile — attaching profile summary`,
      `[${name}] Pasting tailored cover note (${input.coverNote.length} chars)`,
      `[${name}] (simulate mode — not actually submitted)`,
    ];
    await sleep(600);
    return { ok: true, logs };
  };
}

export const adapters: AtsAdapter[] = [
  { name: "greenhouse", matches: (s, u) => s === "greenhouse" || u.includes("greenhouse.io"), submit: simulated("greenhouse") },
  { name: "lever", matches: (s, u) => s === "lever" || u.includes("lever.co"), submit: simulated("lever") },
  { name: "ashby", matches: (s, u) => s === "ashby" || u.includes("ashbyhq.com"), submit: simulated("ashby") },
  { name: "company-site", matches: () => true, submit: simulated("company-site") },
];

export async function applyToJob(input: ApplyInput): Promise<ApplyResult> {
  const mode = process.env.APPLY_MODE ?? "simulate";
  const adapter = adapters.find((a) => a.matches(input.source, input.applyUrl)) ?? adapters[adapters.length - 1];
  if (mode === "simulate") return adapter.submit(input);
  if (mode === "live-cloud") return applyWithBrowserUse(input);
  return {
    ok: false,
    logs: [`APPLY_MODE=${mode} is not supported in apps/worker. Use simulate or live-cloud (see src/apply.ts).`],
    error: `Unsupported APPLY_MODE=${mode}. Use simulate or live-cloud.`,
  };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
