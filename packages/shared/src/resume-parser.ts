/**
 * Heuristic resume / LinkedIn-export text parser. No AI key required.
 *
 * Used by the API (POST /profile/import-resume) and by the mobile app as a
 * demo-mode / offline fallback, so both produce identical structure.
 * Pluggable later: swap `parseResumeText` internals for an LLM call and keep
 * the ParsedProfile return shape.
 *
 * It understands common resume layouts and LinkedIn's "Save to PDF" export
 * text (Summary / Experience / Education / Licenses & Certifications /
 * Skills / Projects sections). It is best-effort by design — the UI always
 * shows a review step before merging into the saved profile.
 */

export interface ProfileProject {
  id: string;
  title: string;
  description: string;
  tech: string[];
  link: string;
  date: string;
}

export interface ProfileExperience {
  id: string;
  role: string;
  company: string;
  location: string;
  startDate: string;
  endDate: string;
  bullets: string[];
}

export interface ProfileEducation {
  id: string;
  school: string;
  degree: string;
  field: string;
  startDate: string;
  endDate: string;
  description: string;
}

export interface ProfileCertification {
  id: string;
  name: string;
  issuer: string;
  date: string;
  link: string;
}

export interface ParsedProfile {
  headline: string;
  summary: string;
  location: string;
  skills: string[];
  projects: ProfileProject[];
  experience: ProfileExperience[];
  education: ProfileEducation[];
  certifications: ProfileCertification[];
  linkedinUrl: string;
  githubUrl: string;
  portfolioUrl: string;
}

export function emptyParsedProfile(): ParsedProfile {
  return {
    headline: "",
    summary: "",
    location: "",
    skills: [],
    projects: [],
    experience: [],
    education: [],
    certifications: [],
    linkedinUrl: "",
    githubUrl: "",
    portfolioUrl: "",
  };
}

type Section = "header" | "summary" | "skills" | "projects" | "experience" | "education" | "certifications" | "other";

const SECTION_PATTERNS: [Section, RegExp][] = [
  ["summary", /^(summary|professional summary|about( me)?|profile|objective|career objective)$/i],
  ["skills", /^(skills|technical skills|core skills|key skills|technologies|tech stack|competencies|tools( (&|and) technologies)?)$/i],
  ["projects", /^(projects|personal projects|selected projects|side projects|key projects|portfolio)$/i],
  ["experience", /^(experience|work experience|professional experience|employment( history)?|work history|career history)$/i],
  ["education", /^(education|academic background|qualifications|academic qualifications)$/i],
  ["certifications", /^(certifications?|licenses? (&|and) certifications?|certificates?|courses? (&|and) certifications?|achievements? (&|and) certifications?)$/i],
  ["other", /^(languages|interests|hobbies|references|awards|honou?rs|publications|volunteering|activities)$/i],
];

const DATE_RE =
  /((?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{4}|\d{4})\s*(?:-|–|—|to)\s*((?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{4}|\d{4}|present|current|now)/i;
const SINGLE_DATE_RE = /(?:issued\s+)?((?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{4}|\d{4})/i;
const URL_RE = /((?:https?:\/\/)?(?:www\.)?[a-z0-9-]+\.[a-z]{2,}(?:\/[^\s,)]*)?)/gi;
const BULLET_RE = /^\s*(?:[-•·*▪◦–—]|\d+[.)])\s+/;

let idCounter = 0;
function makeId(prefix: string, seed: string): string {
  idCounter += 1;
  const slug = seed.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32);
  return `${prefix}-${slug || "item"}-${idCounter}`;
}

function normaliseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/[.,;]+$/, "");
  if (!trimmed) return "";
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function extractUrls(text: string): string[] {
  return [...text.matchAll(URL_RE)]
    .filter((m) => text[(m.index ?? 0) - 1] !== "@") // not an email domain
    .map((m) => normaliseUrl(m[1]))
    .filter((u) => !/\.(pdf|docx?|png|jpe?g|js|ts|tsx|jsx|py|java|json|md)$/i.test(u) && !u.includes("@"))
    // Bare domains only count with a common TLD (so "Node.js" etc. don't);
    // anything with a path (github.com/user) counts.
    .filter((u) => {
      const host = u.replace(/^https?:\/\//, "");
      return host.includes("/") || /\.(com|dev|io|me|in|co|app|site|tech|xyz|net|org)$/i.test(host);
    });
}

function stripUrls(text: string): string {
  return text.replace(URL_RE, "").replace(/\s{2,}/g, " ").replace(/^[\s|·,-]+|[\s|·,-]+$/g, "").trim();
}

/** Split a section's lines into entry blocks (blank-line separated, with a date-anchored fallback). */
function toBlocks(lines: string[]): string[][] {
  const blocks: string[][] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (!line.trim()) {
      if (current.length) blocks.push(current);
      current = [];
    } else {
      current.push(line.trim());
    }
  }
  if (current.length) blocks.push(current);

  // No blank lines at all and many lines → split where a title-ish line is
  // followed (within 2 lines) by a date range, once we're past the first entry.
  if (blocks.length === 1 && blocks[0].length > 6) {
    const all = blocks[0];
    const split: string[][] = [];
    let start = 0;
    for (let i = 2; i < all.length; i++) {
      const looksLikeTitle = !BULLET_RE.test(all[i]) && all[i].length < 90 && !DATE_RE.test(all[i]);
      const dateSoon = DATE_RE.test(all[i + 1] ?? "") || DATE_RE.test(all[i + 2] ?? "");
      const prevWasBulletOrDate = BULLET_RE.test(all[i - 1]) || DATE_RE.test(all[i - 1]);
      if (looksLikeTitle && dateSoon && prevWasBulletOrDate) {
        split.push(all.slice(start, i));
        start = i;
      }
    }
    split.push(all.slice(start));
    if (split.length > 1) return split;
  }
  return blocks;
}

function parseDates(lines: string[]): { startDate: string; endDate: string; rest: string[] } {
  let startDate = "";
  let endDate = "";
  const rest: string[] = [];
  for (const line of lines) {
    const match = line.match(DATE_RE);
    if (match && !startDate) {
      startDate = match[1].trim();
      endDate = match[2].trim();
      // Keep any meaningful text around the date (e.g. "B.Tech · 2019 - 2023").
      const leftover = line.replace(match[0], "").replace(/\([^)]*\)/g, "").replace(/^[\s|·,(-]+|[\s|·,)-]+$/g, "").trim();
      if (leftover.length > 2) rest.push(leftover);
    } else {
      rest.push(line);
    }
  }
  return { startDate, endDate, rest };
}

function bulletsFrom(lines: string[]): { head: string[]; bullets: string[] } {
  const head: string[] = [];
  const bullets: string[] = [];
  for (const line of lines) {
    if (BULLET_RE.test(line)) bullets.push(line.replace(BULLET_RE, "").trim());
    else if (bullets.length) bullets.push(line); // wrapped bullet continuation
    else head.push(line);
  }
  return { head, bullets: bullets.filter(Boolean) };
}

function splitTitleCompany(line: string): { first: string; second: string } {
  const at = line.split(/\s+(?:at|@)\s+/i);
  if (at.length === 2) return { first: at[0].trim(), second: at[1].trim() };
  const parts = line.split(/\s*(?:\||—|–|·|,)\s*/).filter(Boolean);
  if (parts.length >= 2) return { first: parts[0].trim(), second: parts.slice(1).join(", ").trim() };
  return { first: line.trim(), second: "" };
}

function parseExperienceBlock(lines: string[]): ProfileExperience | null {
  const { startDate, endDate, rest } = parseDates(lines);
  const { head, bullets } = bulletsFrom(rest);
  if (!head.length && !bullets.length) return null;
  let role = "";
  let company = "";
  let location = "";
  const first = splitTitleCompany(head[0] ?? "");
  role = first.first;
  company = first.second;
  const extras = head.slice(1);
  if (!company && extras.length) company = extras.shift() ?? "";
  // LinkedIn export order is Company / Role / dates / location — if the first
  // line has no role-ish keyword and the second does, swap.
  const roleish = /(engineer|developer|designer|manager|analyst|intern|lead|architect|consultant|founder|director|specialist|scientist|devops|sde|pm\b|product)/i;
  if (company && !roleish.test(role) && roleish.test(company)) {
    [role, company] = [company, role];
  }
  if (extras.length && extras[0].length < 60) location = extras.shift() ?? "";
  const allBullets = [...bullets, ...extras].filter(Boolean);
  if (!role && !company) return null;
  return {
    id: makeId("exp", `${role}-${company}`),
    role,
    company,
    location,
    startDate,
    endDate,
    bullets: allBullets.slice(0, 12),
  };
}

function parseEducationBlock(lines: string[]): ProfileEducation | null {
  const { startDate, endDate, rest } = parseDates(lines);
  const { head, bullets } = bulletsFrom(rest);
  if (!head.length) return null;
  const school = stripUrls(head[0]);
  let degree = "";
  let field = "";
  const degreeLine = head[1] ?? "";
  if (degreeLine) {
    const parts = degreeLine.split(/\s*(?:·|,|—|–|-)\s*/).filter(Boolean);
    degree = parts[0] ?? "";
    field = parts.slice(1).join(", ");
  }
  return {
    id: makeId("edu", school),
    school,
    degree,
    field,
    startDate,
    endDate,
    description: [...head.slice(2), ...bullets].join(" ").slice(0, 500),
  };
}

function parseProjectBlock(lines: string[]): ProfileProject | null {
  const { startDate, endDate, rest } = parseDates(lines);
  const urls = extractUrls(rest.join(" "));
  const { head, bullets } = bulletsFrom(rest);
  if (!head.length) return null;
  const title = stripUrls(head[0]).split(/\s*(?:\||—|–)\s*/)[0].trim();
  if (!title) return null;
  let tech: string[] = [];
  const descriptionLines: string[] = [];
  for (const line of [...head.slice(1), ...bullets]) {
    const techMatch = line.match(/^(?:tech(?:nologies)?|stack|built with|tools)\s*[:\-]\s*(.+)$/i);
    if (techMatch) {
      tech = techMatch[1].split(/[,|·/]/).map((s) => s.trim()).filter(Boolean).slice(0, 12);
    } else {
      descriptionLines.push(stripUrls(line));
    }
  }
  return {
    id: makeId("proj", title),
    title,
    description: descriptionLines.filter(Boolean).join(" ").slice(0, 800),
    tech,
    link: urls[0] ?? "",
    date: startDate ? (endDate ? `${startDate} - ${endDate}` : startDate) : "",
  };
}

function parseCertificationBlock(lines: string[]): ProfileCertification | null {
  const urls = extractUrls(lines.join(" "));
  const cleaned = lines.map((l) => stripUrls(l.replace(BULLET_RE, ""))).filter(Boolean);
  if (!cleaned.length) return null;
  let date = "";
  const withoutDates = cleaned.map((line) => {
    const issued = line.match(/(?:issued|completed|earned)\s*:?\s*(.+)$/i);
    if (issued && !date) {
      const d = issued[1].match(SINGLE_DATE_RE);
      if (d) date = d[1];
      return line.replace(issued[0], "").trim();
    }
    return line;
  }).filter(Boolean);
  if (!date) {
    const d = withoutDates.join(" ").match(SINGLE_DATE_RE);
    if (d) date = d[1];
  }
  const first = splitTitleCompany(withoutDates[0]);
  const name = first.first.replace(/\s*\d{4}\s*$/, "").trim();
  if (!name) return null;
  const issuer = (first.second || withoutDates[1] || "").replace(/\s*\d{4}\s*$/, "").trim();
  return { id: makeId("cert", name), name, issuer, date, link: urls[0] ?? "" };
}

function parseSkills(lines: string[]): string[] {
  const skills = new Set<string>();
  for (const raw of lines) {
    const line = raw.replace(BULLET_RE, "").replace(/^(?:languages|frameworks|tools|databases|cloud|other)\s*[:\-]\s*/i, "");
    for (const part of line.split(/[,|·•/;]/)) {
      const skill = part.trim().replace(/\.$/, "");
      if (skill && skill.length <= 40 && !skill.includes("@")) skills.add(skill);
    }
  }
  return [...skills].slice(0, 40);
}

export function parseResumeText(text: string): ParsedProfile {
  idCounter = 0;
  const profile = emptyParsedProfile();
  const clean = text.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ");
  const lines = clean.split("\n").map((l) => l.replace(/\s+$/g, ""));

  // Links anywhere in the document.
  for (const url of extractUrls(clean)) {
    const lower = url.toLowerCase();
    if (lower.includes("linkedin.com") && !profile.linkedinUrl) profile.linkedinUrl = url;
    else if (lower.includes("github.com") && !profile.githubUrl) profile.githubUrl = url;
    else if (!profile.portfolioUrl && !/(linkedin|github|twitter|x\.com|instagram|facebook)\.com/.test(lower)) {
      profile.portfolioUrl = url;
    }
  }

  // Bucket lines by section.
  const buckets = new Map<Section, string[]>();
  let current: Section = "header";
  buckets.set(current, []);
  for (const line of lines) {
    const trimmed = line.trim().replace(/:$/, "");
    const header = SECTION_PATTERNS.find(([, re]) => re.test(trimmed));
    if (header && trimmed.length <= 40) {
      current = header[0];
      if (!buckets.has(current)) buckets.set(current, []);
      continue;
    }
    buckets.get(current)!.push(line);
  }

  // Header: name is usually line 1; headline the next non-contact line.
  const headerLines = (buckets.get("header") ?? []).map((l) => l.trim()).filter(Boolean);
  const contactish = /(@|https?:|www\.|linkedin|github|\+?\d[\d\s-]{7,}\d)/i;
  const candidates = headerLines.slice(1).filter((l) => !contactish.test(l) && l.length <= 160);
  if (candidates.length) profile.headline = candidates[0];
  // A short "City, Country" style line in the header is probably location.
  const locationLine = headerLines.find((l) => /^[A-Z][a-zA-Z .]+(,\s*[A-Z][a-zA-Z .]+)+$/.test(l) && l.length < 50 && l !== profile.headline);
  if (locationLine) profile.location = locationLine;

  profile.summary = (buckets.get("summary") ?? []).map((l) => l.trim()).filter(Boolean).join(" ").slice(0, 2000);
  profile.skills = parseSkills(buckets.get("skills") ?? []);
  profile.projects = toBlocks(buckets.get("projects") ?? [])
    .map(parseProjectBlock)
    .filter((p): p is ProfileProject => Boolean(p))
    .slice(0, 20);
  profile.experience = toBlocks(buckets.get("experience") ?? [])
    .map(parseExperienceBlock)
    .filter((p): p is ProfileExperience => Boolean(p))
    .slice(0, 20);
  profile.education = toBlocks(buckets.get("education") ?? [])
    .map(parseEducationBlock)
    .filter((p): p is ProfileEducation => Boolean(p))
    .slice(0, 10);
  profile.certifications = toBlocks(buckets.get("certifications") ?? [])
    .map(parseCertificationBlock)
    .filter((p): p is ProfileCertification => Boolean(p))
    .slice(0, 20);

  return profile;
}
