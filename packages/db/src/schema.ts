import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/* ---------------- Better Auth tables (standard shape) ---------------- */

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
  token: text("token").notNull().unique(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/* ---------------- Kandid tables ---------------- */

/* Rich profile sections (mirror @swipe-jobs/shared types; kept structural
   here so the db package has no dependency on shared). Stored as JSONB so
   adding a field later is a code change, not a migration. */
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

export const profiles = pgTable("profiles", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  headline: text("headline").default("").notNull(),
  summary: text("summary").default("").notNull(),
  location: text("location").default("").notNull(),
  skills: jsonb("skills").$type<string[]>().default([]).notNull(),
  projects: jsonb("projects").$type<ProfileProject[]>().default([]).notNull(),
  experience: jsonb("experience").$type<ProfileExperience[]>().default([]).notNull(),
  education: jsonb("education").$type<ProfileEducation[]>().default([]).notNull(),
  certifications: jsonb("certifications").$type<ProfileCertification[]>().default([]).notNull(),
  resumeText: text("resume_text").default("").notNull(),
  resumeUrl: text("resume_url").default("").notNull(),
  linkedinUrl: text("linkedin_url").default("").notNull(),
  githubUrl: text("github_url").default("").notNull(),
  portfolioUrl: text("portfolio_url").default("").notNull(),
  desiredRoles: jsonb("desired_roles").$type<string[]>().default([]).notNull(),
  remoteOnly: boolean("remote_only").default(false).notNull(),
  minSalaryLpa: real("min_salary_lpa").default(0).notNull(),
  // OPTIONAL Gmail via Composio — only if the user opts in (Profile tab).
  // App + applying work fully without it; OTPs then fall back to manual entry.
  composioConnectionId: text("composio_connection_id"),
  gmailConnectedAt: timestamp("gmail_connected_at"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const jobs = pgTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    company: text("company").notNull(),
    role: text("role").notNull(),
    location: text("location").notNull(),
    remote: boolean("remote").default(false).notNull(),
    salaryMinLpa: real("salary_min_lpa"),
    salaryMaxLpa: real("salary_max_lpa"),
    skills: jsonb("skills").$type<string[]>().default([]).notNull(),
    pitch: text("pitch").default("").notNull(),
    perks: jsonb("perks").$type<string[]>().default([]).notNull(),
    applyUrl: text("apply_url").notNull(),
    // Prefer direct ATS / company career pages over big job boards.
    source: text("source").default("company-site").notNull(), // greenhouse|lever|ashby|company-site|seed
    active: boolean("active").default(true).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("jobs_active_idx").on(t.active)],
);

export const swipeDirection = pgEnum("swipe_direction", ["left", "right", "super"]);

export const swipes = pgTable(
  "swipes",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    jobId: text("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    direction: swipeDirection("direction").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [uniqueIndex("swipes_user_job_idx").on(t.userId, t.jobId)],
);

export const applicationStatus = pgEnum("application_status", [
  "queued",
  "tailoring",
  "applying",
  // Paused mid-apply: site asked for an email OTP and Gmail isn't connected
  // (or no code found) — user enters it manually in the Agent tab.
  "awaiting_otp",
  "submitted",
  "failed",
]);

export const applications = pgTable(
  "applications",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    jobId: text("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    status: applicationStatus("status").default("queued").notNull(),
    priority: integer("priority").default(0).notNull(), // super-like = 1, jumps ahead fairly
    tailoredCoverNote: text("tailored_cover_note").default("").notNull(),
    matchedKeywords: jsonb("matched_keywords").$type<string[]>().default([]).notNull(),
    matchScore: integer("match_score").default(0).notNull(),
    logLines: jsonb("log_lines").$type<string[]>().default([]).notNull(),
    workerId: text("worker_id"),
    // OTP pause state. The code itself is NEVER stored here (or logged):
    // manual codes transit Redis with a 2-minute TTL and are deleted on read.
    otpRequestedAt: timestamp("otp_requested_at"),
    otpChannel: text("otp_channel"), // gmail | manual | null
    error: text("error"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
    submittedAt: timestamp("submitted_at"),
  },
  (t) => [
    index("applications_status_created_idx").on(t.status, t.createdAt),
    uniqueIndex("applications_user_job_idx").on(t.userId, t.jobId),
  ],
);

/** "It's a match" — created when an application is submitted (MVP) or a recruiter likes back (future). */
export const matches = pgTable(
  "matches",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    jobId: text("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    message: text("message").default("").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [uniqueIndex("matches_user_job_idx").on(t.userId, t.jobId)],
);

/** One row per shared VM worker; heartbeat drives the "VM status" UI. */
export const workerHeartbeats = pgTable("worker_heartbeats", {
  workerId: text("worker_id").primaryKey(),
  status: text("status").default("idle").notNull(), // idle | processing
  currentApplicationId: text("current_application_id"),
  processedTotal: integer("processed_total").default(0).notNull(),
  lastSeenAt: timestamp("last_seen_at").defaultNow().notNull(),
});

export const schema = {
  user,
  session,
  account,
  verification,
  profiles,
  jobs,
  swipes,
  applications,
  matches,
  workerHeartbeats,
};
