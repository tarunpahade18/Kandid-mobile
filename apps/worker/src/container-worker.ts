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
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const container = ctx.container;
    if (env.CONTAINER_ENABLED === "true" && container?.running) {
      void ctx.blockConcurrencyWhile(() =>
        container.setInactivityTimeout(INACTIVITY_MS),
      );
    }
  }
  async ensureRunning(): Promise<void> {
    if (this.env.CONTAINER_ENABLED !== "true") return;
    const container = this.ctx.container;
    if (!container) throw new Error("No container is configured");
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
    await container.setInactivityTimeout(INACTIVITY_MS);
  }
}

export default {
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    if (env.CONTAINER_ENABLED !== "true") return;
    await env.WORKER_CONTAINER.getByName("kandid-worker").ensureRunning();
  },
  fetch(): Response {
    return new Response("Container controller");
  },
};
