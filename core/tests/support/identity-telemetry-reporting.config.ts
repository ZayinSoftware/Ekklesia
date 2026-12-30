import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";

/**
 * The control for the schema generator in `identity-telemetry.test.ts`: the generator's own
 * configuration (`identity-schema-generator.config.ts`) without what keeps its telemetry off. The
 * pinned CLI reports with this one when its environment asks for it. Nothing else may use it.
 */
export const auth = betterAuth({
  database: drizzleAdapter({} as never, {
    provider: "pg",
  }),
  secret: "0".repeat(32),
  baseURL: "https://identity-schema-generator.invalid",
});
