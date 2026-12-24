/**
 * Application tailoring — heuristic/template based, no AI key required.
 * Pluggable: swap `tailorApplication` internals for an LLM call later
 * (keep the same return shape) when you add e.g. OPENAI_API_KEY.
 */
export interface TailorInput {
  userName: string;
  headline: string;
  skills: string[];
  resumeText: string;
  /** Rich profile sections (optional) — used to cite real work in the note. */
  projects?: { title: string; description: string; tech: string[] }[];
  experience?: { role: string; company: string; bullets: string[] }[];
  company: string;
  role: string;
  jobSkills: string[];
  pitch: string;
}

export interface TailorOutput {
  coverNote: string;
  matchedKeywords: string[];
  missingKeywords: string[];
  matchScore: number;
  resumeBullets: string[];
}

export function tailorApplication(input: TailorInput): TailorOutput {
  const mine = new Map(input.skills.map((s) => [s.toLowerCase(), s]));
  const matched = input.jobSkills.filter((s) => mine.has(s.toLowerCase()));
  const missing = input.jobSkills.filter((s) => !mine.has(s.toLowerCase()));
  const matchScore = input.jobSkills.length
    ? Math.round(35 + (matched.length / input.jobSkills.length) * 65)
    : 60;

  // Cite the most relevant real project (tech overlap with the job) if any.
  const jobSkillSet = new Set(input.jobSkills.map((s) => s.toLowerCase()));
  const relevantProject = (input.projects ?? [])
    .map((p) => ({ p, overlap: p.tech.filter((t) => jobSkillSet.has(t.toLowerCase())).length }))
    .sort((a, b) => b.overlap - a.overlap)[0]?.p;
  const proofLine = relevantProject
    ? ` Relevant work: ${relevantProject.title}${relevantProject.description ? ` — ${relevantProject.description.replace(/\.$/, "")}` : ""}.`
    : input.experience?.[0]
      ? ` Currently ${input.experience[0].role}${input.experience[0].company ? ` at ${input.experience[0].company}` : ""}.`
      : "";

  const topSkills = (matched.length ? matched : input.skills.slice(0, 3)).join(", ");
  const coverNote =
    `Hi ${input.company} team — I'm ${input.userName}${input.headline ? `, ${input.headline}` : ""}. ` +
    `I'm applying for the ${input.role} role because ${lowerFirst(input.pitch || "the work genuinely excites me")} ` +
    `My strongest relevant skills are ${topSkills || "shipping product fast"}, and I'd love to bring that to ${input.company}. ` +
    `Happy to share work samples and jump on a call.` + proofLine;


  const resumeBullets = matched.map(
    (skill) => `Hands-on ${skill} experience directly relevant to the ${input.role} role at ${input.company}.`,
  );
  for (const exp of (input.experience ?? []).slice(0, 2)) {
    for (const bullet of exp.bullets.slice(0, 2)) resumeBullets.push(bullet);
  }
  if (!resumeBullets.length && input.resumeText) {
    resumeBullets.push(input.resumeText.split("\n").filter(Boolean)[0].slice(0, 160));
  }

  return { coverNote, matchedKeywords: matched, missingKeywords: missing, matchScore, resumeBullets };
}

function lowerFirst(s: string): string {
  const trimmed = s.trim().replace(/\.$/, "");
  return trimmed.charAt(0).toLowerCase() + trimmed.slice(1) + ".";
}
