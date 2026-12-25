import { DurableObject } from "cloudflare:workers";

const INACTIVITY_MS = 10 * 60 * 1000;
const CONTAINER_ENV = [
  "DATABASE_URL",
  "APPLY_MODE",
  "WORKER_ID",
  "POLL_MS",
  "BROWSER_USE_API_KEY",
  "BROWSER_USE_TIMEOUT_MS",
  "BROWSER_USE_MAX_COST_USD",
] as const;

type Env = Partial<Record<(typeof CONTAINER_ENV)[number], string>> & {
  WORKER_CONTAINER: DurableObjectNamespace<WorkerContainer>;
  CONTAINER_ENABLED?: string;
};

export class WorkerContainer extends DurableObject<Env> {
  private serial: Promise<void> = Promise.resolve();
  ensureRunning(): Promise<void> {
    const next = this.serial.then(() => this.reconcile());
    this.serial = next.catch(() => {});
    return next;
  }
  alarm(): Promise<void> {
    return this.ensureRunning();
  }
  private async reconcile(): Promise<void> {
    const container = this.ctx.container;
    if (!container) throw new Error("No container is configured");
    const now = Date.now();
    const day = Math.floor(now / 86400000) * 86400000;
    const start = day + 12600000,
      end = day + 16200000; // 09:00–10:00 Asia/Kolkata
    if (this.env.CONTAINER_ENABLED !== "true" || now < start || now >= end) {
      if (container.running)
        await container.destroy("Outside scheduled window");
      return;
    }
    // Alarms and cron can be delayed, so the cutoff is best-effort.
    await this.ctx.storage.setAlarm(end);
    if (Date.now() < start || Date.now() >= end) {
      if (container.running) await container.destroy("Window ended");
      return;
    }
    if (!container.running) {
      const vars: Record<string, string> = {};
      for (const key of CONTAINER_ENV) {
        const value = this.env[key];
        if (typeof value === "string") vars[key] = value;
      }
      if (!vars.DATABASE_URL) throw new Error("DATABASE_URL is missing");
      if (vars.APPLY_MODE === "live-cloud" && !vars.BROWSER_USE_API_KEY)
        throw new Error("BROWSER_USE_API_KEY is missing");
      container.start({ env: vars, enableInternet: true });
      this.ctx.waitUntil(
        container
          .monitor()
          .catch((error: unknown) => console.error("Container error:", error)),
      );
    }
    await container.setInactivityTimeout(
      Math.min(INACTIVITY_MS, Math.max(1, end - Date.now())),
    );
  }
}

export default {
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    await env.WORKER_CONTAINER.getByName("kandid-worker").ensureRunning();
  },
  fetch(): Response {
    return new Response("Container controller");
  },
};
