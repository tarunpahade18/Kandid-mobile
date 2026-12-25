import "dotenv/config";
import { randomUUID } from "node:crypto";
import {
  applications,
  getDb,
  jobs,
  matches,
  profiles,
  user,
  workerHeartbeats,
  type Db,
} from "@swipe-jobs/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { applyToJob, sleep } from "./apply";
import { tailorApplication } from "./tailor";

/**
 * The shared VM worker. ONE (or a few) of these runs on a small VPS
 * (Contabo/Hetzner ~€5.50/mo) and serves ALL users: it claims the next
 * queued application across the whole platform, tailors it, applies,
 * repeats. Not everyone gets a VM — everyone shares this queue.
 */

const WORKER_ID = process.env.WORKER_ID ?? "vm-worker-01";
const POLL_MS = Number(process.env.POLL_MS ?? 3000);

async function heartbeat(db: Db, status: "idle" | "processing", currentApplicationId: string | null, processedDelta = 0) {
  await db
    .insert(workerHeartbeats)
    .values({ workerId: WORKER_ID, status, currentApplicationId, processedTotal: processedDelta, lastSeenAt: new Date() })
    .onConflictDoUpdate({
      target: workerHeartbeats.workerId,
      set: {
        status,
        currentApplicationId,
        processedTotal: sql`${workerHeartbeats.processedTotal} + ${processedDelta}`,
        lastSeenAt: new Date(),
      },
    });
}

/** Atomically claim the next queued application (super-likes first, then FIFO). */
async function claimNext(db: Db) {
  const rows = await db.execute(sql`
    UPDATE applications
    SET status = 'tailoring', worker_id = ${WORKER_ID}, updated_at = now()
    WHERE id = (
      SELECT id FROM applications
      WHERE status = 'queued'
      ORDER BY priority DESC, created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING *
  `);
  const row = (rows as unknown as { rows?: Record<string, unknown>[] }).rows?.[0]
    ?? (rows as unknown as Record<string, unknown>[])[0];
  return row ? { id: String(row.id), userId: String(row.user_id), jobId: String(row.job_id) } : null;
}

async function appendLogs(db: Db, applicationId: string, lines: string[]) {
  const [row] = await db.select().from(applications).where(eq(applications.id, applicationId));
  await db
    .update(applications)
    .set({ logLines: [...(row?.logLines ?? []), ...lines], updatedAt: new Date() })
    .where(eq(applications.id, applicationId));
}

async function processOne(db: Db): Promise<boolean> {
  const claimed = await claimNext(db);
  if (!claimed) return false;

  await heartbeat(db, "processing", claimed.id);
  console.log(`[${WORKER_ID}] Claimed application ${claimed.id}`);

  try {
    const [job] = await db.select().from(jobs).where(eq(jobs.id, claimed.jobId));
    const [applicant] = await db.select().from(user).where(eq(user.id, claimed.userId));
    const [profile] = await db.select().from(profiles).where(eq(profiles.userId, claimed.userId));
    if (!job || !applicant) throw new Error("Job or user missing");

    // 1) Tailor
    const tailored = tailorApplication({
      userName: applicant.name,
      headline: profile?.headline ?? "",
      skills: profile?.skills ?? [],
      resumeText: profile?.resumeText ?? "",
      projects: profile?.projects ?? [],
      experience: profile?.experience ?? [],
      company: job.company,
      role: job.role,
      jobSkills: job.skills,
      pitch: job.pitch,
    });
    await db
      .update(applications)
      .set({
        tailoredCoverNote: tailored.coverNote,
        matchedKeywords: tailored.matchedKeywords,
        matchScore: tailored.matchScore,
        status: "applying",
        updatedAt: new Date(),
      })
      .where(eq(applications.id, claimed.id));
    await appendLogs(db, claimed.id, [
      `Tailored for ${job.company} — ${tailored.matchScore}% keyword match (${tailored.matchedKeywords.join(", ") || "no direct skill overlap"}).`,
    ]);
    await sleep(800);

    // 2) Apply (simulate by default; live-cloud submits via Browser Use)
    const result = await applyToJob({
      applyUrl: job.applyUrl,
      source: job.source,
      company: job.company,
      role: job.role,
      userName: applicant.name,
      userEmail: applicant.email,
      coverNote: tailored.coverNote,
      resumeText: profile?.resumeText ?? "",
      resumeUrl: profile?.resumeUrl ?? "",
      linkedinUrl: profile?.linkedinUrl ?? "",
      githubUrl: profile?.githubUrl ?? "",
      portfolioUrl: profile?.portfolioUrl ?? "",
      headline: profile?.headline ?? "",
      summary: profile?.summary ?? "",
      location: profile?.location ?? "",
      skills: profile?.skills ?? [],
      projects: profile?.projects ?? [],
      experience: profile?.experience ?? [],
      education: profile?.education ?? [],
      certifications: profile?.certifications ?? [],
    });
    await appendLogs(db, claimed.id, result.logs);

    if (!result.ok) throw new Error(result.error ?? "Apply failed");
    if ((process.env.APPLY_MODE ?? "simulate") === "simulate") {
      throw new Error("Simulation only; no application was submitted.");
    }

    await db
      .update(applications)
      .set({ status: "submitted", submittedAt: new Date(), updatedAt: new Date() })
      .where(eq(applications.id, claimed.id));
    await appendLogs(db, claimed.id, [`Submitted ✓ (${process.env.APPLY_MODE ?? "simulate"} mode)`]);

    // MVP "match": application submitted. Later: recruiter likes back.
    await db
      .insert(matches)
      .values({
        id: randomUUID(),
        userId: claimed.userId,
        jobId: claimed.jobId,
        message: `Your tailored application to ${job.company} (${job.role}) is in. We'll ping you when they respond.`,
      })
      .onConflictDoNothing({ target: [matches.userId, matches.jobId] });

    console.log(`[${WORKER_ID}] Submitted ${applicant.name} → ${job.company} ${job.role}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(applications)
      .set({ status: "failed", error: message, updatedAt: new Date() })
      .where(eq(applications.id, claimed.id));
    await appendLogs(db, claimed.id, [`Failed: ${message}`]);
    console.error(`[${WORKER_ID}] Failed ${claimed.id}: ${message}`);
  }

  await heartbeat(db, "idle", null, 1);
  return true;
}

async function main() {
  const db = getDb();
  if (!db) {
    console.error(
      "DATABASE_URL is not set. Copy apps/worker/.env.example to apps/worker/.env, add your Neon connection string, run npm run db:push from the repo root, then restart the worker.",
    );
    process.exit(1);
  }
  console.log(`[${WORKER_ID}] Shared VM worker online. APPLY_MODE=${process.env.APPLY_MODE ?? "simulate"}. Polling every ${POLL_MS}ms.`);
  await heartbeat(db, "idle", null);

  for (;;) {
    try {
      const didWork = await processOne(db);
      if (!didWork) {
        await heartbeat(db, "idle", null);
        await sleep(POLL_MS);
      }
    } catch (err) {
      console.error(`[${WORKER_ID}] Loop error:`, err instanceof Error ? err.message : err);
      await sleep(POLL_MS);
    }
  }
}

main();
