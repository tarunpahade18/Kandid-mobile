/**
 * Cloudflare Containers host for the Python applying worker.
 * The container runs apps/worker-py (Browser Use + Chromium, simulate by
 * default). This Worker just starts/wakes it: cron every 5 min + /wake.
 * Container sleeps after 5 min idle (sleepAfter) — billing stops at sleep.
 * Env/secrets (DATABASE_URL, REDIS_URL, LLM keys, COMPOSIO_API_KEY) are set
 * with `wrangler secret put` and forwarded via envVars below.
 */
import { Container, getContainer } from "@cloudflare/containers";

export class KandidWorker extends Container {
  defaultPort = 8080;
  sleepAfter = "5m";
  envVars = {
    APPLY_MODE: "simulate", // flip to live-local when keys are set
    WORKER_ID: "cf-worker-01",
    // DATABASE_URL / REDIS_URL / OPENAI_API_KEY / COMPOSIO_API_KEY:
    // injected from Worker secrets at deploy time — see README.
  };
}

interface Env {
  KandidWorker: DurableObjectNamespace<KandidWorker>;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/wake" || url.pathname === "/health") {
      const container = getContainer(env.KandidWorker, "shared-worker");
      return container.fetch(new Request("http://container/health"));
    }
    return new Response("kandid-worker: POST /wake to start the applying worker", { status: 200 });
  },
  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    const container = getContainer(env.KandidWorker, "shared-worker");
    await container.fetch(new Request("http://container/health")).catch(() => {});
  },
};
