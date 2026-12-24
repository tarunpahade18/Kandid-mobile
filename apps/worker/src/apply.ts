/**
 * Apply adapters — one per ATS. We deliberately target direct company
 * career pages / ATS forms (Greenhouse, Lever, Ashby) and skip the big
 * job boards (LinkedIn/Indeed automation gets accounts banned).
 *
 * APPLY_MODE=simulate (default): never touches a real site; logs the steps
 * a real run would take and reports success. This is what ships in the MVP.
 *
 * To go live on the shared VM:
 *   1. npm i -D playwright && npx playwright install chromium (on the VPS)
 *   2. Implement submit() per adapter: open applyUrl, fill name/email/
 *      links, upload resume file, paste tailored cover note, submit,
 *      screenshot the confirmation into logLines/storage.
 *   3. Set APPLY_MODE=live. Add per-site rate limits + a human-review
 *      flag for the first N applications per user. Respect each site's ToS
 *      and the user's explicit consent to apply on their behalf.
 */
export interface ApplyInput {
  applyUrl: string;
  source: string;
  company: string;
  role: string;
  userName: string;
  userEmail: string;
  coverNote: string;
  resumeUrl: string;
  linkedinUrl: string;
  githubUrl: string;
  portfolioUrl: string;
}

export interface ApplyResult {
  ok: boolean;
  logs: string[];
  error?: string;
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
      input.resumeUrl ? `[${name}] Attaching resume: ${input.resumeUrl}` : `[${name}] No resume URL on profile — attaching profile summary`,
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
  if (mode !== "simulate") {
    // Guardrail: live submission is intentionally not implemented in the MVP.
    return {
      ok: false,
      logs: [`APPLY_MODE=${mode} requested, but live ${adapter.name} submission is a TODO (see src/apply.ts).`],
      error: "Live apply not implemented yet — keep APPLY_MODE=simulate.",
    };
  }
  return adapter.submit(input);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
