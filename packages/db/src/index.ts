import { neonConfig, Pool } from "@neondatabase/serverless";
import { drizzle, type NeonDatabase } from "drizzle-orm/neon-serverless";
import ws from "ws";
import { schema } from "./schema";

export * from "./schema";

// Neon serverless Pool needs a WebSocket constructor in Node.
neonConfig.webSocketConstructor = ws as never;

export type Db = NeonDatabase<typeof schema>;

let cached: Db | null = null;
let cachedPool: Pool | null = null;

/**
 * Returns the Drizzle client, or null when DATABASE_URL is not set yet.
 * Tarun adds env later — callers must handle null with a clear 503, not crash.
 */
export function getDb(): Db | null {
  const url = process.env.DATABASE_URL;
  if (!url || url.includes("placeholder")) return null;
  if (!cached) {
    cachedPool = new Pool({ connectionString: url });
    cached = drizzle(cachedPool, { schema });
  }
  return cached;
}

export function requireDb(): Db {
  const db = getDb();
  if (!db) {
    throw new Error(
      "DATABASE_URL is not set. Create a Neon project, copy the connection string into apps/api/.env (see .env.example), then run npm run db:push && npm run db:seed.",
    );
  }
  return db;
}
