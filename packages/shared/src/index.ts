import { z } from "zod";

export * from "./resume-parser";
import type {
  ProfileCertification,
  ProfileEducation,
  ProfileExperience,
  ProfileProject,
} from "./resume-parser";

export const SwipeDirection = z.enum(["left", "right", "super"]);
export type SwipeDirection = z.infer<typeof SwipeDirection>;

export const ApplicationStatus = z.enum([
  "queued",
  "tailoring",
  "applying",
  "submitted",
  "failed",
]);
export type ApplicationStatus = z.infer<typeof ApplicationStatus>;

export const swipeBody = z.object({
  jobId: z.string().min(1),
  direction: SwipeDirection,
});

/* ---------------- Rich profile (LinkedIn-style sections) ---------------- */

const urlOrEmpty = z.string().url().max(500).optional().or(z.literal(""));

export const profileProject = z.object({
  id: z.string().max(80),
  title: z.string().max(160),
  description: z.string().max(1200).default(""),
  tech: z.array(z.string().max(60)).max(16).default([]),
  link: urlOrEmpty.default(""),
  date: z.string().max(60).default(""),
});

export const profileExperience = z.object({
  id: z.string().max(80),
  role: z.string().max(160),
  company: z.string().max(160).default(""),
  location: z.string().max(120).default(""),
  startDate: z.string().max(40).default(""),
  endDate: z.string().max(40).default(""),
  bullets: z.array(z.string().max(500)).max(16).default([]),
});

export const profileEducation = z.object({
  id: z.string().max(80),
  school: z.string().max(200),
  degree: z.string().max(160).default(""),
  field: z.string().max(160).default(""),
  startDate: z.string().max(40).default(""),
  endDate: z.string().max(40).default(""),
  description: z.string().max(800).default(""),
});

export const profileCertification = z.object({
  id: z.string().max(80),
  name: z.string().max(200),
  issuer: z.string().max(160).default(""),
  date: z.string().max(40).default(""),
  link: urlOrEmpty.default(""),
});

export const profileBody = z.object({
  headline: z.string().max(200).optional(),
  summary: z.string().max(3000).optional(),
  location: z.string().max(120).optional(),
  skills: z.array(z.string().max(60)).max(40).optional(),
  projects: z.array(profileProject).max(30).optional(),
  experience: z.array(profileExperience).max(30).optional(),
  education: z.array(profileEducation).max(15).optional(),
  certifications: z.array(profileCertification).max(30).optional(),
  resumeText: z.string().max(60000).optional(),
  resumeUrl: urlOrEmpty,
  linkedinUrl: urlOrEmpty,
  githubUrl: urlOrEmpty,
  portfolioUrl: urlOrEmpty,
  desiredRoles: z.array(z.string().max(80)).max(10).optional(),
  remoteOnly: z.boolean().optional(),
  minSalaryLpa: z.number().min(0).max(1000).optional(),
});
export type ProfileBody = z.infer<typeof profileBody>;

/** Full profile shape the mobile app edits (server row + defaults). */
export interface RichProfile {
  headline: string;
  summary: string;
  location: string;
  skills: string[];
  projects: ProfileProject[];
  experience: ProfileExperience[];
  education: ProfileEducation[];
  certifications: ProfileCertification[];
  resumeText: string;
  resumeUrl: string;
  linkedinUrl: string;
  githubUrl: string;
  portfolioUrl: string;
  desiredRoles: string[];
  remoteOnly: boolean;
  minSalaryLpa: number;
}

export const importResumeBody = z.object({
  text: z.string().min(40, "Paste a bit more of your resume — at least a few lines.").max(80000),
});

export const importResumeFileBody = z.object({
  fileName: z.string().max(255),
  /** Base64 file contents (PDF / DOCX / TXT / MD), max ~6 MB decoded. */
  base64: z.string().min(1).max(9_000_000),
});

export interface Job {
  id: string;
  company: string;
  role: string;
  location: string;
  remote: boolean;
  salaryMinLpa: number | null;
  salaryMaxLpa: number | null;
  skills: string[];
  pitch: string;
  perks: string[];
  applyUrl: string;
  source: string; // greenhouse | lever | ashby | company-site | seed
  matchScore?: number;
}
