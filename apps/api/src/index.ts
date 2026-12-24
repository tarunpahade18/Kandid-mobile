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
import { extractResumeFile, parseResumeWithAi } from "./resume-ai";
import { composioConfigured, createGmailConnectLink, disconnectGmail, findGmailConnection } from "./composio";
import { bullmqPosition, deliverManualOtp, enqueueApplication, queueCounts, redisConfigured } from "./queue";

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
    redis: redisConfigured(), // BullMQ queue; unset → DB polling fallback
    composio: composioConfigured(), // optional Gmail OTP; app works without it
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

  if (application) {
    // BullMQ + Redis mirror for the Python worker; no-op without REDIS_URL
    // (worker DB-polls). DB row above is the source of truth either way.
    await enqueueApplication({
      applicationId: application.id,
      userId: req.userId!,
      priority: application.priority,
      enqueuedAt: Date.now(),
    });
  }
  const position = application ? await queuePosition(application.id) : null;
  res.json({ ok: true, queued: true, applicationId: application?.id ?? null, queuePosition: position });
});

/** 1-based position among queued applications across ALL users (shared VM). */
async function queuePosition(applicationId: string): Promise<number | null> {
  const fromBull = await bullmqPosition(applicationId);
  if (fromBull) return fromBull;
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
    .where(inArray(applications.status, ["queued", "tailoring", "applying", "awaiting_otp"]));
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
    bullmq: await queueCounts(), // null when REDIS_URL unset (DB polling)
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

app.delete("/profile", requireUser, async (req: AuthedRequest, res) => {
  await getDb()!.delete(profiles).where(eq(profiles.userId, req.userId!));
  res.json({ ok: true });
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

/** Parse a new user's resume with AI and persist the validated JSON as their profile. */
app.post("/profile/onboard-resume", requireUser, async (req: AuthedRequest, res) => {
  const uploaded = importResumeFileBody.safeParse(req.body);
  if (!uploaded.success) return res.status(400).json({ error: uploaded.error.flatten() });
  if (!process.env.OPENROUTER_API_KEY) return res.status(503).json({ error: "OpenRouter resume parsing is not configured on the API." });
  try {
    const text = await extractResumeFile(uploaded.data.fileName, uploaded.data.base64);
    const parsed = await parseResumeWithAi(text);
    const db = getDb()!;
    const [profile] = await db.insert(profiles)
      .values({ userId: req.userId!, ...parsed, updatedAt: new Date() })
      .onConflictDoUpdate({ target: profiles.userId, set: { ...parsed, updatedAt: new Date() } })
      .returning();
    res.json({ parsed, profile });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Resume import failed.";
    res.status(message.includes("AI") ? 502 : 422).json({ error: message });
  }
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


/* ---------------- OPTIONAL Gmail (Composio) + manual OTP ----------------
   Gmail is opt-in only, never a signup gate. Without it, OTPs pause the
   application (awaiting_otp) and the user enters the code in the Agent tab. */

app.post("/profile/connect-gmail", requireUser, async (req: AuthedRequest, res) => {
  if (!composioConfigured()) {
    return res.status(503).json({ error: "Gmail connect isn't configured on the server yet (COMPOSIO_API_KEY). The app works fine without it — OTPs will ask you in the Agent tab." });
  }
  try {
    const connectUrl = await createGmailConnectLink(req.userId!);
    res.json({ connectUrl });
  } catch (err) {
    console.error("connect-gmail failed:", err);
    res.status(502).json({ error: "Couldn't create the Gmail connect link. Try again in a minute." });
  }
});

/** Status + sync: after OAuth, first call stores the connection id on profile. */
app.get("/profile/gmail-status", requireUser, async (req: AuthedRequest, res) => {
  const db = getDb()!;
  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, req.userId!));
  if (profile?.composioConnectionId) {
    return res.json({ connected: true, connectedAt: profile.gmailConnectedAt, optional: true });
  }
  if (!composioConfigured()) return res.json({ connected: false, configured: false, optional: true });
  try {
    const conn = await findGmailConnection(req.userId!);
    if (!conn) return res.json({ connected: false, configured: true, optional: true });
    await db
      .insert(profiles)
      .values({ userId: req.userId!, composioConnectionId: conn.connectionId, gmailConnectedAt: new Date(), updatedAt: new Date() })
      .onConflictDoUpdate({ target: profiles.userId, set: { composioConnectionId: conn.connectionId, gmailConnectedAt: new Date(), updatedAt: new Date() } });
    res.json({ connected: true, connectedAt: new Date(), optional: true });
  } catch (err) {
    console.error("gmail-status failed:", err);
    res.json({ connected: false, configured: true, optional: true });
  }
});

app.delete("/profile/connect-gmail", requireUser, async (req: AuthedRequest, res) => {
  const db = getDb()!;
  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, req.userId!));
  if (profile?.composioConnectionId && composioConfigured()) {
    await disconnectGmail(profile.composioConnectionId).catch(() => {});
  }
  await db.update(profiles).set({ composioConnectionId: null, gmailConnectedAt: null, updatedAt: new Date() }).where(eq(profiles.userId, req.userId!));
  res.json({ connected: false, optional: true });
});

/**
 * Manual OTP entry (Agent tab prompt). Code transits Redis (2-min TTL,
 * deleted on worker read) — never stored in Postgres, never logged.
 */
app.post("/applications/:id/otp", requireUser, async (req: AuthedRequest, res) => {
  const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
  if (!/^\d{4,8}$/.test(code)) return res.status(400).json({ error: "Enter the 4–8 digit code from your email." });
  const db = getDb()!;
  const [application] = await db.select().from(applications).where(eq(applications.id, req.params.id));
  if (!application || application.userId !== req.userId) return res.status(404).json({ error: "Application not found." });
  if (application.status !== "awaiting_otp") return res.status(409).json({ error: "This application isn't waiting for an OTP right now." });
  const delivered = await deliverManualOtp(application.id, code);
  if (!delivered) return res.status(503).json({ error: "Manual OTP needs REDIS_URL configured on the server (see README)." });
  res.json({ ok: true }); // code deliberately not echoed/logged
});

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => {
  console.log(`Kandid API on http://localhost:${port}`);
  if (!getDb()) console.warn("⚠️  DATABASE_URL not set — /health works, everything else returns 503 until you add env. See README.");
  if (!process.env.BETTER_AUTH_SECRET) console.warn("⚠️  BETTER_AUTH_SECRET not set — auth disabled until you add env.");
});
