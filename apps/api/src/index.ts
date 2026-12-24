import "dotenv/config";
import { randomUUID } from "node:crypto";
import {
  applications,
  getDb,
  jobs,
  matches,
  profiles,
  swipes,
  workerHeartbeats,
} from "@swipe-jobs/db";
import { importResumeBody, importResumeFileBody, parseResumeText, profileBody, swipeBody } from "@swipe-jobs/shared";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import cors from "cors";
import { and, asc, count, desc, eq, gt, inArray, lt, or } from "drizzle-orm";
import express, { type NextFunction, type Request, type Response } from "express";
import { createAuth } from "./auth";

const app = express();
const auth = createAuth();

app.use(cors({ origin: true, credentials: true }));

/* Better Auth handler must see the raw body — mount before express.json(). */
if (auth) {
  app.all("/api/auth/*", toNodeHandler(auth));
} else {
  app.all("/api/auth/*", (_req, res) => {
    res.status(503).json({
      error:
        "Auth not configured yet. Set DATABASE_URL and BETTER_AUTH_SECRET in apps/api/.env (see .env.example), run npm run db:push, restart the API.",
    });
  });
}

app.use(express.json({ limit: "10mb" })); // resume file import sends base64 (<= ~6 MB file)

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    db: Boolean(getDb()),
    auth: Boolean(auth),
    hint: getDb() ? undefined : "DATABASE_URL not set yet — see README.",
  });
});

/* ---------------- auth guard ---------------- */

interface AuthedRequest extends Request {
  userId?: string;
  userName?: string;
}

async function requireUser(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!auth || !getDb()) {
    return res.status(503).json({ error: "Server not configured: DATABASE_URL / BETTER_AUTH_SECRET missing. See README." });
  }
  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!session) return res.status(401).json({ error: "Sign in first." });
  req.userId = session.user.id;
  req.userName = session.user.name;
  next();
}

function matchScore(profileSkills: string[], jobSkills: string[]): number {
  if (!jobSkills.length) return 50;
  const mine = new Set(profileSkills.map((s) => s.toLowerCase()));
  const hit = jobSkills.filter((s) => mine.has(s.toLowerCase())).length;
  return Math.round(35 + (hit / jobSkills.length) * 65);
}

/* ---------------- jobs deck ---------------- */

app.get("/jobs/deck", requireUser, async (req: AuthedRequest, res) => {
  const db = getDb()!;
  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, req.userId!));
  const swiped = await db.select({ jobId: swipes.jobId }).from(swipes).where(eq(swipes.userId, req.userId!));
  const swipedIds = new Set(swiped.map((s) => s.jobId));

  const remoteOnly = req.query.remoteOnly === "true" || profile?.remoteOnly;
  const minSalary = Number(req.query.minSalaryLpa ?? profile?.minSalaryLpa ?? 0);

  const rows = await db.select().from(jobs).where(eq(jobs.active, true)).orderBy(desc(jobs.createdAt)).limit(100);
  const deck = rows
    .filter((j) => !swipedIds.has(j.id))
    .filter((j) => !remoteOnly || j.remote)
    .filter((j) => !minSalary || (j.salaryMaxLpa ?? 0) >= minSalary)
    .map((j) => ({ ...j, matchScore: matchScore(profile?.skills ?? [], j.skills) }))
    .sort((a, b) => b.matchScore - a.matchScore);

  res.json({ jobs: deck });
});

/* ---------------- swipes → shared queue ---------------- */

app.post("/swipes", requireUser, async (req: AuthedRequest, res) => {
  const parsed = swipeBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const { jobId, direction } = parsed.data;
  const db = getDb()!;

  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job) return res.status(404).json({ error: "Job not found." });

  await db
    .insert(swipes)
    .values({ id: randomUUID(), userId: req.userId!, jobId, direction })
    .onConflictDoUpdate({ target: [swipes.userId, swipes.jobId], set: { direction } });

  if (direction === "left") return res.json({ ok: true, queued: false });

  // Right / super → one row in the SHARED application queue. The VM worker
  // (apps/worker) claims rows in order and tailors + applies.
  const [application] = await db
    .insert(applications)
    .values({
      id: randomUUID(),
      userId: req.userId!,
      jobId,
      status: "queued",
      priority: direction === "super" ? 1 : 0,
      logLines: [`Queued at ${new Date().toISOString()} — waiting for the shared VM worker.`],
    })
    .onConflictDoNothing({ target: [applications.userId, applications.jobId] })
    .returning();

  const position = application ? await queuePosition(application.id) : null;
  res.json({ ok: true, queued: true, applicationId: application?.id ?? null, queuePosition: position });
});

/** 1-based position among queued applications across ALL users (shared VM). */
async function queuePosition(applicationId: string): Promise<number | null> {
  const db = getDb()!;
  const [me] = await db.select().from(applications).where(eq(applications.id, applicationId));
  if (!me || me.status !== "queued") return null;
  const [{ value }] = await db
    .select({ value: count() })
    .from(applications)
    .where(
      and(
        eq(applications.status, "queued"),
        or(
          gt(applications.priority, me.priority),
          and(eq(applications.priority, me.priority), lt(applications.createdAt, me.createdAt)),
        ),
      ),
    );
  return value + 1;
}

/* ---------------- applications + queue status ---------------- */

app.get("/applications", requireUser, async (req: AuthedRequest, res) => {
  const db = getDb()!;
  const mine = await db
    .select({ application: applications, job: jobs })
    .from(applications)
    .innerJoin(jobs, eq(applications.jobId, jobs.id))
    .where(eq(applications.userId, req.userId!))
    .orderBy(desc(applications.createdAt));

  const withPositions = await Promise.all(
    mine.map(async (row) => ({ ...row, queuePosition: await queuePosition(row.application.id) })),
  );
  res.json({ applications: withPositions, vm: await vmStatus() });
});

async function vmStatus() {
  const db = getDb()!;
  const workers = await db.select().from(workerHeartbeats).orderBy(desc(workerHeartbeats.lastSeenAt));
  const [{ value: queueLength }] = await db
    .select({ value: count() })
    .from(applications)
    .where(inArray(applications.status, ["queued", "tailoring", "applying"]));
  const [{ value: submittedTotal }] = await db
    .select({ value: count() })
    .from(applications)
    .where(eq(applications.status, "submitted"));
  const fresh = workers.filter((w) => Date.now() - w.lastSeenAt.getTime() < 30_000);
  return {
    workersOnline: fresh.length,
    worker: fresh[0] ?? workers[0] ?? null,
    queueLength,
    submittedTotal,
    etaMinutesPerApplication: 2,
  };
}

app.get("/queue/status", requireUser, async (_req, res) => {
  res.json(await vmStatus());
});

/** Anonymised shared-queue activity — social proof that the VM is working for everyone. */
app.get("/queue/activity", requireUser, async (_req, res) => {
  const db = getDb()!;
  const rows = await db
    .select({ status: applications.status, company: jobs.company, role: jobs.role, createdAt: applications.createdAt })
    .from(applications)
    .innerJoin(jobs, eq(applications.jobId, jobs.id))
    .orderBy(asc(applications.createdAt))
    .limit(30);
  res.json({ activity: rows.map((r) => ({ ...r, who: "A***" })) });
});

/* ---------------- matches + profile ---------------- */

app.get("/matches", requireUser, async (req: AuthedRequest, res) => {
  const db = getDb()!;
  const rows = await db
    .select({ match: matches, job: jobs })
    .from(matches)
    .innerJoin(jobs, eq(matches.jobId, jobs.id))
    .where(eq(matches.userId, req.userId!))
    .orderBy(desc(matches.createdAt));
  res.json({ matches: rows });
});

app.get("/profile", requireUser, async (req: AuthedRequest, res) => {
  const db = getDb()!;
  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, req.userId!));
  res.json({ profile: profile ?? null });
});

app.put("/profile", requireUser, async (req: AuthedRequest, res) => {
  const parsed = profileBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const db = getDb()!;
  const [profile] = await db
    .insert(profiles)
    .values({ userId: req.userId!, ...parsed.data, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: profiles.userId,
      set: { ...parsed.data, updatedAt: new Date() },
    })
    .returning();
  res.json({ profile });
});

/**
 * Resume scan: paste text (or LinkedIn "Save to PDF" export text) and get a
 * structured profile back for review. Nothing is saved here — the app shows
 * the parsed sections, the user merges/edits, then PUT /profile persists.
 * Heuristic parser (packages/shared), no AI key needed; LLM-pluggable later.
 */
app.post("/profile/import-resume", requireUser, async (req: AuthedRequest, res) => {
  const parsed = importResumeBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  res.json({ parsed: parseResumeText(parsed.data.text), resumeText: parsed.data.text });
});

/** Resume file scan: PDF / DOCX / TXT / MD uploaded as base64 from the app. */
app.post("/profile/import-resume-file", requireUser, async (req: AuthedRequest, res) => {
  const parsed = importResumeFileBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const { fileName, base64 } = parsed.data;
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length > 6 * 1024 * 1024) return res.status(413).json({ error: "Resume file too large (max 6 MB)." });
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  try {
    let text = "";
    if (ext === "pdf") {
      const { PDFParse } = await import("pdf-parse");
      const parser = new PDFParse({ data: new Uint8Array(buffer) });
      try {
        text = (await parser.getText()).text.replace(/\n-- \d+ of \d+ --\n/g, "\n"); // pdf-parse page markers
      } finally {
        await parser.destroy().catch(() => {});
      }
    } else if (ext === "docx") {
      const mammoth = (await import("mammoth")).default;
      text = (await mammoth.extractRawText({ buffer })).value;
    } else if (["txt", "md", "text"].includes(ext)) {
      text = buffer.toString("utf8");
    } else {
      return res.status(415).json({ error: "Unsupported file type. Upload a PDF, DOCX, or TXT resume — or paste the text instead." });
    }
    if (text.trim().length < 40) {
      return res.status(422).json({
        error: "Couldn't read text from that file (scanned-image PDF?). Paste the resume text instead — on LinkedIn: profile → More → Save to PDF, then copy its text.",
      });
    }
    res.json({ parsed: parseResumeText(text), resumeText: text.slice(0, 60000) });
  } catch (err) {
    console.error("Resume file import failed:", err);
    res.status(422).json({ error: "Couldn't parse that file. Try PDF/DOCX/TXT, or paste the resume text instead." });
  }
});

/**
 * LinkedIn import — deliberately NOT a scraper. LinkedIn's ToS prohibits
 * scraping profiles and they actively block it; we never ask for LinkedIn
 * credentials. The supported path: store the URL, and import the data the
 * user exports themselves (LinkedIn → profile → More → Save to PDF, then
 * upload/paste it into the resume scan above, which understands that format).
 */
app.post("/profile/import-linkedin", requireUser, async (req: AuthedRequest, res) => {
  const url = typeof req.body?.linkedinUrl === "string" ? req.body.linkedinUrl.trim() : "";
  if (!/^https?:\/\/(www\.)?linkedin\.com\//i.test(url)) {
    return res.status(400).json({ error: "That doesn't look like a LinkedIn profile URL." });
  }
  const db = getDb()!;
  await db
    .insert(profiles)
    .values({ userId: req.userId!, linkedinUrl: url, updatedAt: new Date() })
    .onConflictDoUpdate({ target: profiles.userId, set: { linkedinUrl: url, updatedAt: new Date() } });
  res.json({
    ok: true,
    linkedinUrl: url,
    imported: false,
    message:
      "LinkedIn blocks profile scraping (and their ToS forbids it), so we saved your URL but didn't pull data from it. " +
      "To import: on LinkedIn open your profile → More → Save to PDF, then upload that PDF (or paste its text) in Scan resume — we parse that format directly.",
  });
});

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => {
  console.log(`Candid Hire API on http://localhost:${port}`);
  if (!getDb()) console.warn("⚠️  DATABASE_URL not set — /health works, everything else returns 503 until you add env. See README.");
  if (!process.env.BETTER_AUTH_SECRET) console.warn("⚠️  BETTER_AUTH_SECRET not set — auth disabled until you add env.");
});
