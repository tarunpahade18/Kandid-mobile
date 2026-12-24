import { DurableObject } from "cloudflare:workers";

interface Env {
  KandidWorker: DurableObjectNamespace<KandidWorker>;
  DATABASE_URL?: string;
  REDIS_URL?: string;
  APPLY_MODE?: string;
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  GOOGLE_API_KEY?: string;
  BROWSER_USE_API_KEY?: string;
  COMPOSIO_API_KEY?: string;
}

const PORT = 8080;
const INACTIVITY_TIMEOUT_MS = 5 * 60 * 1000;
const REQUIRED = ["DATABASE_URL"] as const;

function missingSecrets(env: Env): string[] {
  return REQUIRED.filter((name) => !env[name]);
}

export class KandidWorker extends DurableObject<Env> {
  private starting: Promise<void> | undefined;

  async fetch(request: Request): Promise<Response> {
    const missing = missingSecrets(this.env);
    if (missing.length) {
      return Response.json(
        { ok: false, configured: false, missing },
        { status: 503 },
      );
    }

    this.starting ??= this.startAndWaitForPort().finally(() => {
      this.starting = undefined;
    });
    await this.starting;
    const url = new URL(request.url);
    url.protocol = "http:";
    url.host = "container";
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    return this.ctx.container!.getTcpPort(PORT).fetch(forwarded);
  }

  private async startAndWaitForPort(): Promise<void> {
    const container = this.ctx.container!;
    if (!container.running) {
      const lastIngest = (await this.ctx.storage.get<number>("lastJobIngestAt")) ?? 0;
      const runIngest = Date.now() - lastIngest >= 24 * 60 * 60 * 1000;
      container.start({
        image: container.images.base,
        instance: "standard-1",
        enableInternet: true,
        env: {
          DATABASE_URL: this.env.DATABASE_URL!,
          REDIS_URL: this.env.REDIS_URL ?? "",
          APPLY_MODE: this.env.APPLY_MODE ?? "simulate",
          WORKER_ID: "cf-worker-01",
          JOB_INGEST_ON_START: runIngest ? "1" : "0",
          OPENAI_API_KEY: this.env.OPENAI_API_KEY ?? "",
          ANTHROPIC_API_KEY: this.env.ANTHROPIC_API_KEY ?? "",
          GOOGLE_API_KEY: this.env.GOOGLE_API_KEY ?? "",
          BROWSER_USE_API_KEY: this.env.BROWSER_USE_API_KEY ?? "",
          COMPOSIO_API_KEY: this.env.COMPOSIO_API_KEY ?? "",
        },
      });
      if (runIngest) await this.ctx.storage.put("lastJobIngestAt", Date.now());
    }
    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);

    const port = container.getTcpPort(PORT);
    let lastError: unknown;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const response = await port.fetch("http://container/health", {
          signal: AbortSignal.timeout(1000),
        });
        await response.body?.cancel();
        if (response.ok) return;
        lastError = new Error(`Health check returned ${response.status}`);
      } catch (error) {
        lastError = error;
      }
      await scheduler.wait(200);
    }
    throw new Error("Container did not become ready on port 8080", { cause: lastError });
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      const missing = missingSecrets(env);
      return Response.json(
        { ok: missing.length === 0, configured: missing.length === 0, missing },
        { status: missing.length ? 503 : 200 },
      );
    }
    const id = env.KandidWorker.idFromName("shared-worker");
    return ctx.exports.KandidWorker.get(id).fetch(request);
  },

  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    if (missingSecrets(env).length) return;
    const id = env.KandidWorker.idFromName("shared-worker");
    ctx.waitUntil(
      ctx.exports.KandidWorker.get(id)
        .fetch(new Request("https://worker.internal/health"))
        .then((response) => response.body?.cancel()),
    );
  },
} satisfies ExportedHandler<Env>;
