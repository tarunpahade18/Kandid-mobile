/**
 * BullMQ queue (producer side) + Redis mirror the Python worker consumes.
 *
 * Why both? BullMQ is a Node library — its on-Redis job format (hashes +
 * Lua moveToActive scripts) isn't something a Python worker can consume
 * reliably. So the API:
 *   1. enqueues a real BullMQ job (jobId = applicationId, super-like
 *      priority) — BullMQ owns queue visibility: position, counts, retries;
 *   2. mirrors the same job onto a Redis sorted set `kandid:apply-queue`
 *      that apps/worker-py pops with BZPOPMIN (score = FIFO, super-likes
 *      jump ahead). Payload is plain JSON, identical in both.
 * Postgres stays the source of truth: the worker atomically claims the
 * application row before applying, so a duplicate pop is a no-op, and if
 * REDIS_URL is unset everything gracefully falls back to DB polling.
 *
 * REDIS_URL works with local Redis, docker-compose Redis, or Upstash
 * (rediss://… — ioredis handles TLS; BullMQ needs maxRetriesPerRequest:null).
 */
import { Queue } from "bullmq";
import IORedis from "ioredis";

export const QUEUE_NAME = "applications";
export const MIRROR_KEY = "kandid:apply-queue";
export const PER_USER_CONCURRENCY = Number(process.env.PER_USER_CONCURRENCY ?? 2);

export interface ApplicationJob {
  applicationId: string;
  userId: string;
  priority: number; // 1 = super-like
  enqueuedAt: number;
}

let redis: IORedis | null = null;
let queue: Queue<ApplicationJob> | null = null;

export function redisConfigured(): boolean {
  return Boolean(process.env.REDIS_URL);
}

function getRedis(): IORedis | null {
  if (!process.env.REDIS_URL) return null;
  if (!redis) {
    redis = new IORedis(process.env.REDIS_URL, { maxRetriesPerRequest: null, enableReadyCheck: false });
    redis.on("error", (err) => console.warn("Redis error (queue degrades to DB polling):", err.message));
  }
  return redis;
}

function getQueue(): Queue<ApplicationJob> | null {
  const connection = getRedis();
  if (!connection) return null;
  if (!queue) queue = new Queue<ApplicationJob>(QUEUE_NAME, { connection });
  return queue;
}

/** Mirror score: lower pops first. Super-likes subtract a day of FIFO time. */
export function mirrorScore(job: ApplicationJob): number {
  return job.enqueuedAt - job.priority * 86_400_000;
}

export function serializeJob(job: ApplicationJob): string {
  return JSON.stringify(job);
}

/** Enqueue after the DB row exists. No-op (DB polling) when Redis is unset. */
export async function enqueueApplication(job: ApplicationJob): Promise<boolean> {
  const q = getQueue();
  const r = getRedis();
  if (!q || !r) return false;
  try {
    await q.add("apply", job, {
      jobId: job.applicationId,
      // BullMQ priority: lower = sooner. Super-like 1, normal 10.
      priority: job.priority > 0 ? 1 : 10,
      attempts: 3,
      backoff: { type: "exponential", delay: 30_000 },
      removeOnComplete: 100,
      removeOnFail: 100,
    });
    await r.zadd(MIRROR_KEY, mirrorScore(job), serializeJob(job));
    return true;
  } catch (err) {
    console.warn("enqueueApplication failed, worker will DB-poll instead:", err);
    return false;
  }
}

/** 1-based position from BullMQ waiting+prioritized lists; null → use DB. */
export async function bullmqPosition(applicationId: string): Promise<number | null> {
  const q = getQueue();
  if (!q) return null;
  try {
    const waiting = await q.getJobs(["prioritized", "waiting", "delayed"], 0, 500);
    const idx = waiting.findIndex((j) => j.id === applicationId);
    return idx >= 0 ? idx + 1 : null;
  } catch {
    return null;
  }
}

export async function queueCounts(): Promise<Record<string, number> | null> {
  const q = getQueue();
  if (!q) return null;
  try {
    return await q.getJobCounts("waiting", "prioritized", "active", "completed", "failed", "delayed");
  } catch {
    return null;
  }
}

/**
 * Manual-OTP transit: user types the code in the Agent tab, worker reads it
 * once. Stored ONLY in Redis with a 2-minute TTL, deleted on read, never in
 * Postgres, never logged. Returns false when Redis isn't configured.
 */
export async function deliverManualOtp(applicationId: string, code: string): Promise<boolean> {
  const r = getRedis();
  if (!r) return false;
  await r.set(`kandid:otp:${applicationId}`, code, "EX", 120);
  return true;
}
