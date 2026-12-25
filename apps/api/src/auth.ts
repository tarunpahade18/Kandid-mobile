import { expo } from "@better-auth/expo";
import { getDb, schema } from "@swipe-jobs/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer } from "better-auth/plugins";

/**
 * Better Auth instance, or null until DATABASE_URL + BETTER_AUTH_SECRET exist.
 * Email/password and native Apple ID-token sign-in; Expo plugin + bearer carry the RN session.
 */
export function createAuth() {
  const db = getDb();
  if (!db || !process.env.BETTER_AUTH_SECRET) return null;
  return betterAuth({
    database: drizzleAdapter(db, { provider: "pg", schema }),
    secret: process.env.BETTER_AUTH_SECRET,
    baseURL: process.env.BETTER_AUTH_URL ?? "http://localhost:4000",
    emailAndPassword: { enabled: true },
    socialProviders: {
      apple: {
        clientId: process.env.APPLE_APP_BUNDLE_IDENTIFIER ?? "ai.bytestock.kandid",
        appBundleIdentifier: process.env.APPLE_APP_BUNDLE_IDENTIFIER ?? "ai.bytestock.kandid",
      },
    },
    trustedOrigins: ["kandid://", "exp://", "https://appleid.apple.com"],
    plugins: [expo(), bearer()],
  });
}

export type Auth = NonNullable<ReturnType<typeof createAuth>>;
