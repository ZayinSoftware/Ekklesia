import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { identityTelemetryOptions, switchOffIdentityTelemetry } from "./src/identity/telemetry.js";

/**
 * Drives the pinned Better Auth CLI's canonical schema generator for
 * `pnpm identity:schema:generate` and `pnpm identity:schema:validate`.
 *
 * This file is a development-time aid only: it is never imported by application, factory, or
 * runtime code, never opens a database connection, and intentionally omits our custom table
 * names so the generator always produces Better Auth's official default (unrenamed) schema for
 * comparison against core/src/identity/schema.ts. Do not add plugins or providers here.
 */

// As every executable that builds an instance does first. The CLI loads this file before it reports
// anything, and it reports by itself too, so this is what keeps both silent.
switchOffIdentityTelemetry(process.env);

export const auth = betterAuth({
  database: drizzleAdapter({} as never, {
    provider: "pg",
  }),
  secret: "0".repeat(32),
  baseURL: "https://identity-schema-generator.invalid",
  // As in every instance Core builds. It changes no schema.
  telemetry: identityTelemetryOptions(),
});
